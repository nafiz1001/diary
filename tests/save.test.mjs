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

  await assert.rejects(linux.save({ draftKey: entryId, text: 'invented merged' }), NewerTextError);
  await linux.acceptNewerText(entryId, error.entry.heads.map((head) => head.revisionId));
  await linux.save({ draftKey: entryId, text: 'invented merged' });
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

const headIds = async (device, entryId) =>
  (await device.storage.getEntry(entryId)).heads.map((head) => head.revisionId);

test('a corrected draft stays linked when the save of another entry confirms its first text', async () => {
  const { bucket, linux } = setup();
  const { entryId: other } = await linux.save({ draftKey: 'new', text: 'invented other' });
  bucket.loseNextResponse = true;
  await assert.rejects(linux.save({ draftKey: 'new', text: 'invented tpyo' }), UnconfirmedError);
  await linux.keepDraft('new', 'invented typo', []);
  await linux.save({
    draftKey: other, text: 'invented other, updated', openedRevisionIds: await headIds(linux, other),
  });
  await linux.save({ draftKey: 'new', text: 'invented typo' });
  assert.deepEqual(await linux.texts(), [['invented other, updated'], ['invented typo']]);
});

test('text typed after the draft is cleared is a new entry, also after a lost response', async () => {
  const { bucket, linux } = setup();
  bucket.loseNextResponse = true;
  await assert.rejects(linux.save({ draftKey: 'new', text: 'invented first' }), UnconfirmedError);
  await linux.keepDraft('new', '', []);
  await linux.keepDraft('new', 'invented unrelated', []);
  await linux.save({ draftKey: 'new', text: 'invented unrelated' });
  assert.deepEqual(await linux.texts(), [['invented first'], ['invented unrelated']]);
});

test('after a lost response the own text of this device is not a newer text', async () => {
  const { bucket, linux } = setup();
  const { entryId } = await linux.save({ draftKey: 'new', text: 'invented one' });
  const openedRevisionIds = await headIds(linux, entryId);
  bucket.loseNextResponse = true;
  await assert.rejects(linux.save({ draftKey: entryId, text: 'invented two', openedRevisionIds }), UnconfirmedError);
  const list = bucket.list;
  bucket.list = async () => { throw new TypeError('offline'); };
  await assert.rejects(linux.save({ draftKey: entryId, text: 'invented three', openedRevisionIds }), /offline/);
  bucket.list = list;
  // The page still has the revision ids from before the lost response.
  await linux.save({ draftKey: entryId, text: 'invented three', openedRevisionIds });
  assert.deepEqual(await linux.texts(), [['invented three']]);
});

test('a save reports the pull problems of other devices', async () => {
  const { bucket, linux, phone } = setup();
  await phone.save({ draftKey: 'new', text: 'invented on the phone' });
  bucket.objects.get('changes/phone/00000001')[20] ^= 1;
  const { problems } = await linux.save({ draftKey: 'new', text: 'invented on linux' });
  assert.match(problems.join(), /cannot be decrypted/);
  assert.deepEqual(await linux.texts(), [['invented on linux']]);
});
