/** @typedef {import('./types.js').Storage} Storage */
/** @typedef {import('./types.js').ChangeToApply} ChangeToApply */

import { mergeRevision } from './entries.js';

/**
 * @typedef {object} Settings
 * @property {string} bucketName
 * @property {string} keyId
 * @property {CryptoKey} signingKey Non-extractable.
 * @property {CryptoKey} dataKey Non-extractable.
 * @property {string} deviceId
 */

/**
 * @template T
 * @param {IDBRequest<T>} request
 * @returns {Promise<T>}
 */
function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** @returns {Promise<IDBDatabase>} */
function openDatabase() {
  const request = indexedDB.open('diary', 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('settings');
    request.result.createObjectStore('drafts');
    request.result.createObjectStore('entries', { keyPath: 'entryId' });
    request.result.createObjectStore('lastNumbers');
  };
  return result(request);
}

/**
 * @returns {Promise<Storage & {
 *   getSettings: () => Promise<Settings | undefined>,
 *   setSettings: (settings: Settings) => Promise<void>,
 * }>}
 */
export async function openLocalStorage() {
  const database = await openDatabase();

  /**
   * @template T
   * @param {string[]} storeNames
   * @param {IDBTransactionMode} mode
   * @param {(store: (name: string) => IDBObjectStore) => Promise<T>} action Must await only database requests.
   * @returns {Promise<T>}
   */
  async function transact(storeNames, mode, action) {
    const transaction = database.transaction(storeNames, mode);
    const done = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
    const value = await action((name) => transaction.objectStore(name));
    await done;
    return value;
  }

  /**
   * @param {string} storeName
   * @param {IDBValidKey} key
   */
  const read = (storeName, key) =>
    transact([storeName], 'readonly', (store) => result(store(storeName).get(key)));

  /**
   * @param {string} storeName
   * @param {unknown} value
   * @param {IDBValidKey} key
   */
  const write = async (storeName, value, key) => {
    await transact([storeName], 'readwrite', (store) => result(store(storeName).put(value, key)));
  };

  return {
    getSettings: () => read('settings', 'settings'),
    setSettings: (settings) => write('settings', settings, 'settings'),
    getPending: () => read('settings', 'pending'),
    setPending: (pending) => write('settings', pending, 'pending'),
    getDraft: (key) => read('drafts', key),
    setDraft: (key, draft) => write('drafts', draft, key),
    async deleteDraft(key) {
      await transact(['drafts'], 'readwrite', (store) => result(store('drafts').delete(key)));
    },
    listEntries: () => transact(['entries'], 'readonly', (store) => result(store('entries').getAll())),
    getEntry: (entryId) => read('entries', entryId),
    getLastNumber: async (deviceId) => (await read('lastNumbers', deviceId)) ?? 0,

    async applyChange({ revisions, deviceId, number, clearPending, savedDraft }) {
      await transact(['entries', 'lastNumbers', 'drafts', 'settings'], 'readwrite', async (store) => {
        for (const revision of revisions) {
          const entry = await result(store('entries').get(revision.entryId));
          store('entries').put(mergeRevision(entry, revision));
        }
        store('lastNumbers').put(number, deviceId);
        if (clearPending) store('settings').delete('pending');
        if (savedDraft) {
          const draft = await result(store('drafts').get(savedDraft.key));
          if (draft?.text === savedDraft.text) store('drafts').delete(savedDraft.key);
        }
      });
    },
  };
}
