// TSV and Markdown output equal the output of the former Python app.
// All dates and times without "UTC" are in the timezone of the device.

/** @typedef {import('./types.js').Entry} Entry */
/** @typedef {import('./types.js').EntryRecord} EntryRecord */

/** @typedef {{ createdSince?: string, descending?: boolean }} ExportOptions createdSince is YYYY-MM-DD. */

const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/**
 * @param {number} value
 * @param {number} [length]
 */
const pad = (value, length = 2) => String(value).padStart(length, '0');

/** @param {Date} date */
const localDay = (date) => `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** @param {Date} date */
const localTime = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;

/** @param {string} timestamp */
export function formatViewerTime(timestamp) {
  const date = new Date(timestamp);
  return `${localDay(date)} (${weekdays[date.getDay()]}) ${localTime(date)}`;
}

/** @param {string} timestamp */
function formatExportTime(timestamp) {
  const date = new Date(timestamp);
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? '-' : '+';
  const minutes = Math.abs(offset);
  return `${localDay(date)}T${localTime(date)}${sign}${pad(Math.floor(minutes / 60))}${pad(minutes % 60)}`;
}

/**
 * @param {Entry[]} entries
 * @param {ExportOptions} [options]
 * @returns {Entry[]}
 */
export function selectEntries(entries, { createdSince, descending = false } = {}) {
  let since = '';
  if (createdSince) {
    const [year, month, day] = createdSince.split('-').map(Number);
    since = new Date(year, month - 1, day).toISOString().replace('Z', '000Z');
  }
  const direction = descending ? -1 : 1;
  return entries
    .filter((entry) => entry.heads[0].createdAt >= since)
    .sort((a, b) => (a.heads[0].createdAt < b.heads[0].createdAt ? -direction : direction));
}

/** @param {string} text */
const escapeText = (text) => text.replaceAll('\n', '\\n').replaceAll('\r', '\\r').replaceAll('\t', '\\t');

/**
 * @param {Entry[]} entries
 * @param {ExportOptions} [options]
 */
export function toTsv(entries, options) {
  /** @param {string} field */
  const quote = (field) => (field.includes('"') ? `"${field.replaceAll('"', '""')}"` : field);
  const rows = selectEntries(entries, options).map(({ heads: [head] }) =>
    [formatExportTime(head.createdAt), quote(escapeText(head.text))]);
  return [['created_at', 'entry_text'], ...rows].map((row) => `${row.join('\t')}\r\n`).join('');
}

/**
 * @param {Entry[]} entries
 * @param {ExportOptions} [options]
 */
export function toMarkdown(entries, options) {
  const rows = selectEntries(entries, options).map(({ heads: [head] }) =>
    `|${formatExportTime(head.createdAt)}|${escapeText(head.text)}|\n`);
  return `|created_at|entry_text|\n|-|-|\n${rows.join('')}`;
}

/**
 * Keeps both texts of a conflict.
 *
 * @param {Entry[]} entries
 * @param {ExportOptions} [options]
 */
export function toJson(entries, options) {
  const records = selectEntries(entries, options).flatMap((entry) =>
    entry.heads.map(({ entryId, revisionId, createdAt, changedAt, text }) =>
      ({ entryId, revisionId, createdAt, changedAt, text })));
  return `${JSON.stringify({ version: 1, entries: records }, null, 2)}\n`;
}

/**
 * @param {string} json
 * @returns {EntryRecord[]}
 */
export function parseJson(json) {
  const content = JSON.parse(json);
  if (content?.version !== 1 || !Array.isArray(content.entries)) {
    throw new Error('This is not a diary JSON file.');
  }
  return content.entries.map((/** @type {any} */ record, /** @type {number} */ index) => {
    const { entryId, revisionId, createdAt, changedAt, text } = record ?? {};
    const valid = [entryId, revisionId, text].every((value) => typeof value === 'string')
      && timestampPattern.test(createdAt) && timestampPattern.test(changedAt);
    if (!valid) throw new Error(`Entry ${index + 1} of the file is not valid.`);
    return { entryId, revisionId, createdAt, changedAt, text };
  });
}
