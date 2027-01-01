// In-memory versions of the bucket and the local storage.

import { mergeRevision } from '../app/entries.js';
import { createDiary } from '../app/sync.js';

/** @typedef {import('../app/types.js').Bucket} Bucket */
/** @typedef {import('../app/types.js').Storage} Storage */

export function createMemoryBucket() {
  /** @type {Map<string, Uint8Array>} */
  const objects = new Map();
  const bucket = {
    objects,
    /** @type {string[]} */
    gets: [],
    /** @type {string[]} */
    puts: [],
    offline: false,
    // The object arrives, but the response does not.
    loseNextResponse: false,
    async list({ prefix = '', delimiter = '', startAfter = '' } = {}) {
      if (bucket.offline) throw new TypeError('offline');
      const names = [...objects.keys()].filter((name) => name.startsWith(prefix) && name > startAfter).sort();
      if (!delimiter) return { names, prefixes: [] };
      const prefixes = new Set(names.map((name) =>
        name.slice(0, name.indexOf(delimiter, prefix.length) + 1)));
      return { names: [], prefixes: [...prefixes] };
    },
    async get(name) {
      if (bucket.offline) throw new TypeError('offline');
      bucket.gets.push(name);
      return objects.get(name);
    },
    async put(name, body) {
      if (bucket.offline) throw new TypeError('offline');
      bucket.puts.push(name);
      objects.set(name, body.slice());
      if (bucket.loseNextResponse) {
        bucket.loseNextResponse = false;
        throw new TypeError('no response');
      }
    },
  };
  return bucket;
}

/** @returns {Storage} */
export function createMemoryStorage() {
  const drafts = new Map();
  const entries = new Map();
  const lastNumbers = new Map();
  let pending;
  const copy = (value) => (value === undefined ? undefined : structuredClone(value));
  const updateDraft = (key, change) => {
    const draft = copy(change(copy(drafts.get(key))));
    if (draft) drafts.set(key, draft);
    else drafts.delete(key);
    return copy(draft);
  };
  return {
    getDraft: async (key) => copy(drafts.get(key)),
    updateDraft: async (key, change) => updateDraft(key, change),
    getPending: async () => copy(pending),
    async setPending(value, changeDraft) {
      pending = copy(value);
      if (value.draftKey !== null) updateDraft(value.draftKey, changeDraft);
    },
    listEntries: async () => copy([...entries.values()]),
    getEntry: async (entryId) => copy(entries.get(entryId)),
    getLastNumber: async (deviceId) => lastNumbers.get(deviceId) ?? 0,
    async applyChange({ revisions, deviceId, number, clearPending, savedDraft }) {
      for (const revision of revisions) {
        entries.set(revision.entryId, mergeRevision(entries.get(revision.entryId), copy(revision)));
      }
      lastNumbers.set(deviceId, number);
      if (clearPending) pending = undefined;
      if (savedDraft && drafts.get(savedDraft.key)?.text === savedDraft.text) drafts.delete(savedDraft.key);
    },
  };
}

export function createDataKey() {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/**
 * @param {ReturnType<typeof createMemoryBucket>} bucket
 * @param {CryptoKey} dataKey
 * @param {string} deviceId
 */
export function createDevice(bucket, dataKey, deviceId) {
  const storage = createMemoryStorage();
  let queue = Promise.resolve();
  let clock = new Date('2027-01-01T12:00:00Z');
  const device = {
    storage,
    /** @param {string} timestamp */
    setClock(timestamp) { clock = new Date(timestamp); },
    texts: async () => (await storage.listEntries()).map((entry) => entry.heads.map((head) => head.text)),
    ...createDiary({
      bucket, storage, dataKey, deviceId,
      lock: (task) => {
        const result = queue.then(task);
        queue = result.catch(() => {});
        return result;
      },
      now: () => { clock = new Date(clock.getTime() + 1000); return clock; },
    }),
  };
  return device;
}
