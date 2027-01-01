/**
 * One saved text of an entry. It is never changed.
 *
 * @typedef {object} Revision
 * @property {1} version
 * @property {string} entryId
 * @property {string} revisionId
 * @property {string[]} previousRevisionIds
 * @property {string} createdAt UTC, for example 2027-01-01T19:00:00.000000Z
 * @property {string} changedAt UTC, same form
 * @property {string} text
 */

/**
 * @typedef {object} Entry
 * @property {string} entryId
 * @property {Revision[]} heads Revisions that no other revision replaces, newest first. Two or more are a conflict.
 * @property {string[]} replacedIds
 */

/**
 * @typedef {object} EntryRecord One entry text in the JSON import and export format.
 * @property {string} entryId
 * @property {string} revisionId
 * @property {string} createdAt
 * @property {string} changedAt
 * @property {string} text
 */

/**
 * @typedef {object} Draft
 * @property {string} text
 * @property {string[]} openedRevisionIds The revisions that the user saw when the edit started.
 * @property {string} [entryId] Set when a new-entry draft continues an entry that is already saved.
 */

/**
 * @typedef {object} PendingChange An encrypted change that the bucket has not confirmed.
 * @property {string} objectName
 * @property {Uint8Array} bytes
 * @property {number} number
 * @property {Revision[]} revisions
 * @property {string | null} draftKey
 */

/**
 * @typedef {object} ChangeToApply
 * @property {Revision[]} revisions
 * @property {string} deviceId
 * @property {number} number Sequence number of the change object.
 * @property {boolean} [clearPending]
 * @property {{ key: string, text: string }} [savedDraft] Deleted only if its text is still this text.
 */

/**
 * @typedef {object} Storage
 * @property {(key: string) => Promise<Draft | undefined>} getDraft
 * @property {(key: string, draft: Draft) => Promise<void>} setDraft
 * @property {(key: string) => Promise<void>} deleteDraft
 * @property {() => Promise<PendingChange | undefined>} getPending
 * @property {(pending: PendingChange) => Promise<void>} setPending
 * @property {() => Promise<Entry[]>} listEntries
 * @property {(entryId: string) => Promise<Entry | undefined>} getEntry
 * @property {(deviceId: string) => Promise<number>} getLastNumber
 * @property {(change: ChangeToApply) => Promise<void>} applyChange Atomic.
 */

/**
 * @typedef {object} Bucket
 * @property {(options?: { prefix?: string, delimiter?: string, startAfter?: string }) =>
 *   Promise<{ names: string[], prefixes: string[] }>} list
 * @property {(objectName: string) => Promise<Uint8Array>} get
 * @property {(objectName: string, body: Uint8Array) => Promise<void>} put
 */

export {};
