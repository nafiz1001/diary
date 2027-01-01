/** @typedef {import('./types.js').Entry} Entry */
/** @typedef {import('./types.js').Revision} Revision */

/**
 * Adds one revision to an entry. The order of the calls does not change the result.
 * Times only sort revisions that do not replace each other, so a wrong clock cannot hide an edit.
 *
 * @param {Entry | undefined} entry
 * @param {Revision} revision
 * @returns {Entry}
 */
export function mergeRevision(entry, revision) {
  const replacedIds = new Set([...(entry?.replacedIds ?? []), ...revision.previousRevisionIds]);
  const byId = new Map((entry?.heads ?? []).map((head) => [head.revisionId, head]));
  byId.set(revision.revisionId, revision);
  const heads = [...byId.values()]
    .filter((head) => !replacedIds.has(head.revisionId))
    .sort((a, b) => (a.changedAt < b.changedAt || (a.changedAt === b.changedAt && a.revisionId < b.revisionId)
      ? 1
      : -1));
  return { entryId: revision.entryId, heads, replacedIds: [...replacedIds] };
}
