import assert from 'node:assert/strict';
import test from 'node:test';

import { NewerTextError, UnconfirmedError } from '../app/sync.js';
import { createDataKey, createDevice, createMemoryBucket } from './memory.mjs';

const dataKey = await createDataKey();

function setup() {
  const bucket = createMemoryBucket();
  return { bucket, linux: createDevice(bucket, dataKey, 'linux'), phone: createDevice(bucket, dataKey, 'phone') };
}

test('a save uploads one object and removes the draft', async () => {
  const { bucket, linux } = setup();
  await linux.save({ draftKey: 'new', text: 'invented' });
  assert.deepEqual(bucket.puts, ['changes/linux/00000001']);
  assert.deepEqual(await linux.texts(), [['invented']]);
  assert.equal(await linux.storage.getDraft('new'), undefined);
  assert.equal(await linux.storage.getPending(), undefined);
});

test('without a network the save fails and the draft stays', async () => {
  const { bucket, linux } = setup();
  bucket.offline = true;
  await assert.rejects(linux.save({ draftKey: 'new', text: 'invented' }), /offline/);
  assert.equal((await linux.storage.getDraft('new')).text, 'invented');
  assert.deepEqual(await linux.texts(), []);
});

test('after a lost response the same text makes no second entry', async () => {
  const { bucket, linux, phone } = setup();
  bucket.loseNextResponse = true;
  await assert.rejects(linux.save({ draftKey: 'new', text: 'invented' }), UnconfirmedError);
  assert.equal((await linux.storage.getDraft('new')).text, 'invented');
  await linux.save({ draftKey: 'new', text: 'invented' });
  await phone.pull();
  assert.deepEqual(await phone.texts(), [['invented']]);
  assert.deepEqual(bucket.puts, ['changes/linux/00000001', 'changes/linux/00000001']);
});

test('after a lost response a different text is a new revision of the entry', async () => {
  const { bucket, linux, phone } = setup();
  bucket.loseNextResponse = true;
  await assert.rejects(linux.save({ draftKey: 'new', text: 'invented first' }), UnconfirmedError);
  await linux.save({ draftKey: 'new', text: 'invented second' });
  await phone.pull();
  assert.deepEqual(await linux.texts(), [['invented second']]);
  assert.deepEqual(await phone.texts(), [['invented second']]);
  assert.equal(await linux.storage.getDraft('new'), undefined);
});

test('the link to the entry stays when the network fails after the confirmation', async () => {
  const { bucket, linux } = setup();
  bucket.loseNextResponse = true;
  await assert.rejects(linux.save({ draftKey: 'new', text: 'invented first' }), UnconfirmedError);
  const list = bucket.list;
  bucket.list = async () => { throw new TypeError('offline'); };
  await assert.rejects(linux.save({ draftKey: 'new', text: 'invented second' }), /offline/);
  bucket.list = list;
  await linux.save({ draftKey: 'new', text: 'invented third' });
  assert.deepEqual(await linux.texts(), [['invented third']]);
});

test('an unconfirmed object is uploaded before a save of another entry', async () => {
  const { bucket, linux } = setup();
  bucket.loseNextResponse = true;
  await assert.rejects(linux.save({ draftKey: 'new', text: 'invented one' }), UnconfirmedError);
  await linux.save({ draftKey: 'other', text: 'invented two' });
  assert.deepEqual(bucket.puts, ['changes/linux/00000001', 'changes/linux/00000001', 'changes/linux/00000002']);
  assert.deepEqual((await linux.texts()).flat().sort(), ['invented one', 'invented two']);
  assert.equal(await linux.storage.getDraft('new'), undefined);
});

test('an update stops when another device has a newer text', async () => {
  const { linux, phone } = setup();
  const { entryId } = await linux.save({ draftKey: 'new', text: 'invented' });
  await phone.pull();
  const opened = (await linux.storage.getEntry(entryId)).heads.map((head) => head.revisionId);
  await phone.save({ draftKey: entryId, text: 'invented on the phone', openedRevisionIds: opened });

  const error = await linux.save({ draftKey: entryId, text: 'invented on linux', openedRevisionIds: opened })
    .catch((caught) => caught);
  assert.ok(error instanceof NewerTextError);
  assert.equal(error.entry.heads[0].text, 'invented on the phone');
  assert.equal((await linux.storage.getDraft(entryId)).text, 'invented on linux');

  await linux.save({
    draftKey: entryId, text: 'invented merged',
    openedRevisionIds: error.entry.heads.map((head) => head.revisionId),
  });
  await phone.pull();
  assert.deepEqual(await phone.texts(), [['invented merged']]);
});

test('two saves at the same time use two sequence numbers', async () => {
  const { bucket, linux } = setup();
  await Promise.all([
    linux.save({ draftKey: 'new', text: 'invented one' }),
    linux.save({ draftKey: 'other', text: 'invented two' }),
  ]);
  assert.deepEqual(bucket.puts, ['changes/linux/00000001', 'changes/linux/00000002']);
});
