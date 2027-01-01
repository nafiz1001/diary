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
 * Makes the draft continue the revision that was made from it. Without this, more text in the draft becomes a
 * second entry, or the revision looks like a newer text of another device.
 *
 * @param {string} draftKey
 * @param {Revision} revision
 * @returns {import('./types.js').DraftChange}
 */
const continueRevision = (draftKey, { entryId, revisionId }) => (draft) => {
  // A new-entry draft without the entry id was cleared after the save started, so its text is another entry.
  const belongsToEntry = draftKey === entryId || draft?.entryId === entryId;
  return draft && belongsToEntry ? { ...draft, entryId, openedRevisionIds: [revisionId] } : draft;
};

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
    const { draftKey, revisions, number } = pending;
    const savedDraft = draftKey === null ? undefined : { key: draftKey, text: revisions[0].text };
    await storage.applyChange({ revisions, deviceId, number, clearPending: true, savedDraft });
    // The user can clear the draft of an update and type again during the upload.
    if (draftKey !== null) await storage.updateDraft(draftKey, continueRevision(draftKey, revisions[0]));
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
    await storage.setPending(pending, draftKey === null
      ? (draft) => draft
      : continueRevision(draftKey, revisions[0]));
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
   * @param {string[]} openedRevisionIds Used only if there is no draft yet.
   */
  async function keepDraft(draftKey, text, openedRevisionIds) {
    await storage.updateDraft(draftKey, (draft) =>
      (text === '' ? undefined : { openedRevisionIds, ...draft, text }));
  }

  return {
    keepDraft,

    /**
     * Records that the user saw the newer text, so the next save of the draft replaces it.
     *
     * @param {string} draftKey
     * @param {string[]} revisionIds
     */
    async acceptNewerText(draftKey, revisionIds) {
      await storage.updateDraft(draftKey, (draft) => draft && { ...draft, openedRevisionIds: revisionIds });
    },

    pull: () => lock(pullChanges),

    /**
     * Returns only after the bucket confirms the text.
     *
     * @param {object} edit
     * @param {string} edit.draftKey 'new' or an entry id.
     * @param {string} edit.text
     * @param {string[]} [edit.openedRevisionIds] Used only if there is no draft yet.
     * @returns {Promise<{ entryId: string, problems: string[] }>} The problems of the pull before the upload.
     */
    save: ({ draftKey, text, openedRevisionIds = [] }) => lock(async () => {
      await keepDraft(draftKey, text, openedRevisionIds);
      const pending = await storage.getPending();
      if (pending) {
        await uploadPending(pending);
        const saved = pending.revisions[0];
        if (pending.draftKey === draftKey && saved.text === text) return { entryId: saved.entryId, problems: [] };
      }

      const newEntryId = draftKey === 'new' ? randomId() : draftKey;
      const draft = await storage.updateDraft(draftKey, (current) => current && { entryId: newEntryId, ...current });
      const entryId = draft?.entryId ?? newEntryId;
      const opened = draft?.openedRevisionIds ?? openedRevisionIds;

      const { problems } = await pullChanges();

      const entry = await storage.getEntry(entryId);
      if (entry && entry.heads.some((head) => !opened.includes(head.revisionId))) {
        throw new NewerTextError(entry);
      }
      const time = toTimestamp(now());
      /** @type {Revision} */
      const revision = {
        version: 1,
        entryId,
        revisionId: randomId(),
        previousRevisionIds: entry ? entry.heads.map((head) => head.revisionId) : [],
        createdAt: entry?.heads[0].createdAt ?? time,
        changedAt: time,
        text,
      };
      await uploadChange([revision], draftKey);
      return { entryId, problems };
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
