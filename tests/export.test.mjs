// The fixtures are the output of the former Python app for the entries of entries.json.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { mergeRevision } from '../app/entries.js';
import { formatViewerTime, parseJson, toJson, toMarkdown, toTsv } from '../app/export_formats.js';

const fixture = (name) => readFile(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
const records = parseJson(await fixture('entries.json'));
const entries = records.map((record) =>
  mergeRevision(undefined, { version: 1, previousRevisionIds: [], ...record }));

/**
 * @param {string} timezone
 * @param {() => void} run
 */
function inTimezone(timezone, run) {
  const previous = process.env.TZ;
  process.env.TZ = timezone;
  try {
    run();
  } finally {
    process.env.TZ = previous ?? '';
    if (previous === undefined) delete process.env.TZ;
  }
}

const expected = {
  ascending: await fixture('all_ascending.tsv'),
  descending: await fixture('all_descending.md'),
  sinceTsv: await fixture('since_2026_11_01.tsv'),
  sinceMarkdown: await fixture('since_2027_01_01.md'),
};

test('TSV and Markdown equal the Python output in America/Montreal', () => {
  inTimezone('America/Montreal', () => {
    assert.equal(toTsv(entries), expected.ascending);
    assert.equal(toMarkdown(entries, { descending: true }), expected.descending);
    assert.equal(toTsv(entries, { createdSince: '2026-11-01', descending: true }), expected.sinceTsv);
    assert.equal(toMarkdown(entries, { createdSince: '2027-01-01' }), expected.sinceMarkdown);
  });
});

test('another timezone changes the shown times and not the stored times', () => {
  inTimezone('Asia/Tokyo', () => {
    assert.equal(formatViewerTime('2027-01-01T05:00:00.000000Z'), '2027-01-01 (Fri) 14:00:00');
    assert.match(toTsv(entries), /2027-01-01T14:00:00\+0900/);
    assert.deepEqual(parseJson(toJson(entries)), records);
  });
});

test('a file with a bad time is not imported', () => {
  const bad = JSON.stringify({ version: 1, entries: [{ ...records[0], createdAt: '2027-01-01' }] });
  assert.throws(() => parseJson(bad), /Entry 1/);
});
