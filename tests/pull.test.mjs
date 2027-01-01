import assert from 'node:assert/strict';
import test from 'node:test';

import { createDataKey, createDevice, createMemoryBucket } from './memory.mjs';

const dataKey = await createDataKey();

function setup() {
  const bucket = createMemoryBucket();
  const device = (id) => createDevice(bucket, dataKey, id);
  return { bucket, device, linux: device('linux'), phone: device('phone') };
}

const heads = async (device, entryId) => (await device.storage.getEntry(entryId)).heads;

/** Two devices update the same revision at the same time. */
async function makeConflict({ bucket, linux, phone }) {
  const { entryId } = await linux.save({ draftKey: 'new', text: 'invented' });
  await phone.pull();
  const openedRevisionIds = (await heads(linux, entryId)).map((head) => head.revisionId);
  const list = bucket.list;
  // Neither device can see the change of the other one before it saves.
  bucket.list = async () => ({ names: [], prefixes: [] });
  phone.setClock('2027-01-02T12:00:00Z');
  await linux.save({ draftKey: entryId, text: 'invented on linux', openedRevisionIds });
  await phone.save({ draftKey: entryId, text: 'invented on phone', openedRevisionIds });
  bucket.list = list;
  return entryId;
}

test('a conflict shows the newest text first and an update removes it', async () => {
  const devices = setup();
  const { linux, phone, device } = devices;
  const entryId = await makeConflict(devices);
  const third = device('third');
  for (const each of [linux, phone, third]) {
    await each.pull();
    assert.deepEqual(await each.texts(), [['invented on phone', 'invented on linux']]);
  }

  const openedRevisionIds = (await heads(linux, entryId)).map((head) => head.revisionId);
  await linux.save({ draftKey: entryId, text: 'invented merged', openedRevisionIds });
  for (const each of [phone, third]) {
    await each.pull();
    assert.deepEqual(await each.texts(), [['invented merged']]);
  }
});

test('a wrong clock does not hide a newer edit', async () => {
  const { linux, phone, device } = setup();
  linux.setClock('2030-01-01T00:00:00Z');
  const { entryId } = await linux.save({ draftKey: 'new', text: 'invented with a future clock' });
  await phone.pull();
  const openedRevisionIds = (await heads(phone, entryId)).map((head) => head.revisionId);
  await phone.save({ draftKey: entryId, text: 'invented edit', openedRevisionIds });
  const third = device('third');
  await third.pull();
  assert.deepEqual(await third.texts(), [['invented edit']]);
});

test('a pull downloads only new objects', async () => {
  const { bucket, linux, phone } = setup();
  await linux.save({ draftKey: 'new', text: 'invented one' });
  await phone.pull();
  await linux.save({ draftKey: 'new', text: 'invented two' });
  bucket.gets.length = 0;
  await phone.pull();
  assert.deepEqual(bucket.gets, ['changes/linux/00000002']);
});

test('a missing number stops that device only, until the object is there', async () => {
  const { bucket, linux, phone, device } = setup();
  await linux.save({ draftKey: 'new', text: 'invented one' });
  await linux.save({ draftKey: 'new', text: 'invented two' });
  await phone.save({ draftKey: 'new', text: 'invented from phone' });
  const first = bucket.objects.get('changes/linux/00000001');
  bucket.objects.delete('changes/linux/00000001');

  const third = device('third');
  const { problems } = await third.pull();
  assert.match(problems.join(), /Change 1 of device linux is missing/);
  assert.deepEqual(await third.texts(), [['invented from phone']]);

  bucket.objects.set('changes/linux/00000001', first);
  assert.deepEqual((await third.pull()).problems, []);
  assert.equal((await third.texts()).length, 3);
});

test('a changed object stops the pull for that device', async () => {
  const { bucket, linux, phone } = setup();
  await linux.save({ draftKey: 'new', text: 'invented' });
  bucket.objects.get('changes/linux/00000001')[20] ^= 1;
  assert.match((await phone.pull()).problems.join(), /cannot be decrypted/);
  assert.deepEqual(await phone.texts(), []);
});

test('an import that runs two times adds each entry one time', async () => {
  const { bucket, linux, phone } = setup();
  const records = Array.from({ length: 1201 }, (_, number) => ({
    entryId: `entry-${number}`,
    revisionId: `revision-${number}`,
    createdAt: '2026-01-01T00:00:00.000000Z',
    changedAt: '2026-01-01T00:00:00.000000Z',
    text: `invented ${number}`,
  }));
  assert.deepEqual(await linux.importEntries(records), { imported: 1201, skipped: 0 });
  assert.equal(bucket.puts.length, 3);
  assert.deepEqual(await linux.importEntries(records), { imported: 0, skipped: 1201 });
  await phone.pull();
  assert.equal((await phone.texts()).length, 1201);
  assert.deepEqual(await phone.importEntries(records), { imported: 0, skipped: 1201 });
});
