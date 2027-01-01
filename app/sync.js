/** @typedef {import('./types.js').Bucket} Bucket */
/** @typedef {import('./types.js').Draft} Draft */
/** @typedef {import('./types.js').Entry} Entry */
/** @typedef {import('./types.js').EntryRecord} EntryRecord */
/** @typedef {import('./types.js').PendingChange} PendingChange */
/** @typedef {import('./types.js').Revision} Revision */
/** @typedef {import('./types.js').Storage} Storage */

import { encrypt, decrypt } from './encryption.js';

const numberLength = 8;
const importChunkSize = 500;

/** The bucket did not confirm an upload, so the result is not known. */
export class UnconfirmedError extends Error {}

/** Another device saved a text that the user has not seen. */
export class NewerTextError extends Error {
  /** @param {Entry} entry */
  constructor(entry) {
    super('Another device has a newer text.');
    this.entry = entry;
  }
}

/**
 * @param {string} deviceId
 * @param {number} number
 */
function changeName(deviceId, number) {
  return `changes/${deviceId}/${String(number).padStart(numberLength, '0')}`;
}

/** @param {Date} date */
export function toTimestamp(date) {
  return date.toISOString().replace('Z', '000Z');
}

/**
 * @param {object} options
 * @param {Bucket} options.bucket
 * @param {Storage} options.storage
 * @param {CryptoKey} options.dataKey
 * @param {string} options.deviceId
 * @param {<T>(task: () => Promise<T>) => Promise<T>} options.lock Runs one task at a time across tabs.
 * @param {() => Date} [options.now]
 * @param {() => string} [options.randomId]
 */
export function createDiary({
  bucket, storage, dataKey, deviceId, lock, now = () => new Date(), randomId = () => crypto.randomUUID(),
}) {
  /** @param {PendingChange} pending */
  async function uploadPending(pending) {
    try {
      await bucket.put(pending.objectName, pending.bytes);
    } catch (error) {
      throw new UnconfirmedError('The bucket did not confirm the upload.', { cause: error });
    }
    const draft = pending.draftKey === null ? undefined : { key: pending.draftKey, text: pending.revisions[0].text };
    await storage.applyChange({
      revisions: pending.revisions, deviceId, number: pending.number, clearPending: true, savedDraft: draft,
    });
  }

  /**
   * @param {Revision[]} revisions
   * @param {string | null} draftKey
   */
  async function uploadChange(revisions, draftKey) {
    const number = (await storage.getLastNumber(deviceId)) + 1;
    const objectName = changeName(deviceId, number);
    const bytes = await encrypt(dataKey, objectName, { version: 1, revisions });
    const pending = { objectName, bytes, number, revisions, draftKey };
    await storage.setPending(pending);
    await uploadPending(pending);
  }

  /**
   * @param {string} otherDeviceId
   * @returns {Promise<string | null>} A problem that stopped the pull for this device.
   */
  async function pullDevice(otherDeviceId) {
    let lastNumber = await storage.getLastNumber(otherDeviceId);
    const { names } = await bucket.list({
      prefix: `changes/${otherDeviceId}/`,
      startAfter: lastNumber > 0 ? changeName(otherDeviceId, lastNumber) : undefined,
    });
    for (const name of names) {
      const number = lastNumber + 1;
      // A gap or a bad object stops here, so a later pull can still get the missing change.
      if (name !== changeName(otherDeviceId, number)) {
        return `Change ${number} of device ${otherDeviceId} is missing.`;
      }
      const bytes = await bucket.get(name);
      let change;
      try {
        change = await decrypt(dataKey, name, bytes);
      } catch {
        return `Change ${number} of device ${otherDeviceId} cannot be decrypted.`;
      }
      if (change.version !== 1) return `Update the app to read change ${number} of device ${otherDeviceId}.`;
      await storage.applyChange({ revisions: change.revisions, deviceId: otherDeviceId, number });
      lastNumber = number;
    }
    return null;
  }

  async function pullChanges() {
    const { prefixes } = await bucket.list({ prefix: 'changes/', delimiter: '/' });
    /** @type {string[]} */
    const problems = [];
    for (const prefix of prefixes) {
      const otherDeviceId = prefix.split('/')[1];
      if (otherDeviceId === deviceId) continue;
      const problem = await pullDevice(otherDeviceId);
      if (problem) problems.push(problem);
    }
    return { problems };
  }

  /**
   * Keeps the typed text on this device. An empty text removes the draft.
   *
   * @param {string} draftKey 'new' or an entry id.
   * @param {string} text
   * @param {string[]} openedRevisionIds
   */
  async function keepDraft(draftKey, text, openedRevisionIds) {
    if (text === '') {
      await storage.deleteDraft(draftKey);
      return;
    }
    const existing = await storage.getDraft(draftKey);
    // A new-entry view does not know the revisions of an entry that its draft continues.
    const opened = openedRevisionIds.length > 0 ? openedRevisionIds : existing?.openedRevisionIds ?? [];
    await storage.setDraft(draftKey, { ...existing, text, openedRevisionIds: opened });
  }

  return {
    keepDraft,

    pull: () => lock(pullChanges),

    /**
     * Returns only after the bucket confirms the text.
     *
     * @param {object} edit
     * @param {string} edit.draftKey 'new' or an entry id.
     * @param {string} edit.text
     * @param {string[]} [edit.openedRevisionIds]
     * @returns {Promise<{ entryId: string }>}
     */
    save: ({ draftKey, text, openedRevisionIds = [] }) => lock(async () => {
      await keepDraft(draftKey, text, openedRevisionIds);
      let entryId = draftKey === 'new' ? (await storage.getDraft(draftKey))?.entryId : draftKey;
      let opened = (await storage.getDraft(draftKey))?.openedRevisionIds ?? openedRevisionIds;

      const pending = await storage.getPending();
      if (pending) {
        await uploadPending(pending);
        if (pending.draftKey === draftKey) {
          const saved = pending.revisions[0];
          if (saved.text === text) return { entryId: saved.entryId };
          // The new text replaces the confirmed one, so a lost response makes no second entry.
          entryId = saved.entryId;
          opened = [saved.revisionId];
          await storage.setDraft(draftKey, { text, entryId, openedRevisionIds: opened });
        }
      }

      await pullChanges();

      const entry = entryId ? await storage.getEntry(entryId) : undefined;
      if (entry && entry.heads.some((head) => !opened.includes(head.revisionId))) {
        throw new NewerTextError(entry);
      }
      const time = toTimestamp(now());
      /** @type {Revision} */
      const revision = {
        version: 1,
        entryId: entryId ?? randomId(),
        revisionId: randomId(),
        previousRevisionIds: entry ? entry.heads.map((head) => head.revisionId) : [],
        createdAt: entry?.heads[0].createdAt ?? time,
        changedAt: time,
        text,
      };
      await uploadChange([revision], draftKey);
      return { entryId: revision.entryId };
    }),

    /**
     * Saves the entries whose id does not exist yet.
     *
     * @param {EntryRecord[]} records
     * @returns {Promise<{ imported: number, skipped: number }>} Numbers of entry texts.
     */
    importEntries: (records) => lock(async () => {
      const pending = await storage.getPending();
      if (pending) await uploadPending(pending);
      const { problems } = await pullChanges();
      // An unread change can hold an id of the file. An import then makes the entry twice.
      if (problems.length > 0) throw new Error(`Import stopped. ${problems.join(' ')}`);

      const existing = new Set((await storage.listEntries()).map((entry) => entry.entryId));
      const revisions = records
        .filter((record) => !existing.has(record.entryId))
        .map((record) => /** @type {Revision} */ ({ version: 1, previousRevisionIds: [], ...record }));
      for (let start = 0; start < revisions.length; start += importChunkSize) {
        await uploadChange(revisions.slice(start, start + importChunkSize), null);
      }
      return { imported: revisions.length, skipped: records.length - revisions.length };
    }),
  };
}
