/** @typedef {import('./types.js').Entry} Entry */
/** @typedef {import('./types.js').Revision} Revision */

import { createBucket, importSigningKey } from './bucket.js';
import { bucketEndpoint, bucketRegion } from './bucket_config.js';
import { createKeyFile, unlockKeyFile } from './encryption.js';
import { formatViewerTime, parseJson, selectEntries, toJson, toMarkdown, toTsv } from './export_formats.js';
import { openLocalStorage } from './local_storage.js';
import { createDiary, NewerTextError, UnconfirmedError } from './sync.js';

/**
 * @template {HTMLElement} [T=HTMLElement]
 * @param {string} id
 * @returns {T}
 */
const element = (id) => /** @type {T} */ (document.getElementById(id));

const submissionStatus = element('submission-status');
const syncStatus = element('sync-status');
const submissionText = /** @type {HTMLTextAreaElement} */ (element('submission-text'));
const submissionButton = /** @type {HTMLButtonElement} */ (element('submission-button'));

const storage = await openLocalStorage();

/** @type {ReturnType<typeof createDiary> | undefined} */
let diary;

// The entry that the text area edits.
let draftKey = 'new';
/** @type {string[]} */
let openedRevisionIds = [];

/**
 * @param {import('./local_storage.js').Settings} settings
 */
function openDiary(settings) {
  diary = createDiary({
    bucket: createBucket({ ...settings, endpoint: bucketEndpoint, region: bucketRegion }),
    storage,
    dataKey: settings.dataKey,
    deviceId: settings.deviceId,
    // The cast is necessary because the DOM types do not unwrap the promise of the task.
    lock: (task) => /** @type {Promise<any>} */ (navigator.locks.request('diary', task)),
  });
}

/** @param {unknown} error */
const describe = (error) => (error instanceof Error ? error.message : String(error));

/**
 * @param {string} tag
 * @param {string} text
 */
function textElement(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

/** @param {Revision[]} revisions */
function otherTexts(revisions) {
  return revisions.map((revision) => {
    const block = document.createElement('div');
    const text = textElement('div', revision.text);
    text.className = 'break-hard';
    block.append(textElement('strong', `Other text, changed ${formatViewerTime(revision.changedAt)}`), text);
    return block;
  });
}

/** @param {string} entryId 'new' for a new entry. */
async function showSubmission(entryId) {
  const entry = entryId === 'new' ? undefined : await storage.getEntry(entryId);
  const draft = await storage.getDraft(entryId);
  if (entryId !== 'new' && !entry) {
    location.hash = '#viewer';
    return;
  }
  // Set together with the text, so that typing cannot store the text of one entry as the draft of another.
  draftKey = entryId;
  openedRevisionIds = draft?.openedRevisionIds ?? entry?.heads.map((head) => head.revisionId) ?? [];
  submissionText.value = draft?.text ?? entry?.heads[0].text ?? '';
  submissionButton.textContent = entry ? 'Update' : 'Submit';
  element('other-texts').replaceChildren(...otherTexts(entry?.heads.slice(1) ?? []));
}

async function showViewer() {
  const parameters = new URLSearchParams(location.hash.split('?')[1]);
  /**
   * @param {string} name
   * @param {number} fallback
   */
  const count = (name, fallback) => {
    const value = Number.parseInt(parameters.get(name) ?? '', 10);
    return value >= 0 ? value : fallback;
  };
  const limit = count('limit', 10);
  const requestedOffset = count('offset', 0);
  const entries = selectEntries(await storage.listEntries(), { descending: true });
  const total = entries.length;
  const offset = total > 0 ? Math.min(requestedOffset, total - 1) : 0;
  const previousOffset = Math.max(offset - limit, 0);

  /** @param {number} newOffset */
  const page = (newOffset) => `#viewer?limit=${limit}&offset=${newOffset}`;
  /** @type {HTMLAnchorElement} */ (element('latest-link')).href = page(0);
  /** @type {HTMLAnchorElement} */ (element('previous-link')).href = page(previousOffset);
  /** @type {HTMLAnchorElement} */ (element('next-link')).href = page(offset + limit);
  element('newer-links').hidden = previousOffset >= offset;
  element('next-link').hidden = offset + limit >= total || limit === 0;
  /** @type {HTMLInputElement} */ (element('limit')).value = String(limit);
  /** @type {HTMLInputElement} */ (element('offset')).value = String(offset);
  element('total').textContent = `Total Notes: ${total}`;

  element('viewer-rows').replaceChildren(...entries.slice(requestedOffset, requestedOffset + limit).map((entry) => {
    const [head, ...others] = entry.heads;
    const row = document.createElement('tr');
    const note = textElement('td', head.text);
    note.className = 'break-hard';
    if (others.length > 0) {
      note.prepend(textElement('em', 'Conflict: update to keep one text.\n'));
      note.append(...otherTexts(others));
    }
    const link = /** @type {HTMLAnchorElement} */ (textElement('a', 'Update'));
    link.href = `#update/${encodeURIComponent(entry.entryId)}`;
    const actions = document.createElement('td');
    actions.append(link);
    row.append(textElement('td', formatViewerTime(head.createdAt)), note, actions);
    return row;
  }));
}

async function render() {
  const [route] = location.hash.slice(1).split('?');
  const [name, argument] = route.split('/');
  const view = !diary || name === 'setup' ? 'setup'
    : name === 'viewer' || name === 'export' ? name
      : 'submission';
  submissionStatus.textContent = '';
  for (const section of document.querySelectorAll('main > section')) {
    /** @type {HTMLElement} */ (section).hidden = section.id !== `${view}-view`;
  }
  if (view === 'submission') await showSubmission(name === 'update' ? decodeURIComponent(argument) : 'new');
  if (view === 'viewer') await showViewer();
}

async function sync() {
  if (!diary) return;
  syncStatus.textContent = 'Syncing...';
  try {
    const { problems } = await diary.pull();
    syncStatus.textContent = problems.length > 0 ? problems.join(' ') : 'Synced.';
  } catch (error) {
    syncStatus.textContent = `Sync failed. ${describe(error)}`;
    return;
  }
  // The text area is not drawn again, because the user can be typing.
  if (location.hash.startsWith('#viewer')) await showViewer();
}

submissionText.addEventListener('input', () => {
  diary?.keepDraft(draftKey, submissionText.value, openedRevisionIds);
});

element('submission-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!diary) return;
  const key = draftKey;
  const text = submissionText.value;
  const verb = key === 'new' ? ['submit', 'submitted'] : ['update', 'updated'];

  submissionButton.disabled = true;
  submissionStatus.textContent = 'Submitting...';
  try {
    const { entryId, problems } = await diary.save({ draftKey: key, text, openedRevisionIds });
    const entry = await storage.getEntry(entryId);
    if (draftKey === key) {
      openedRevisionIds = key === 'new' ? [] : entry?.heads.map((head) => head.revisionId) ?? [];
      // Text typed during the upload stays.
      if (submissionText.value === text) {
        if (key === 'new') submissionText.value = '';
      } else {
        await diary.keepDraft(key, submissionText.value, openedRevisionIds);
      }
      element('other-texts').replaceChildren();
    }
    submissionStatus.textContent = problems.length === 0
      ? `Successfully ${verb[1]} entry.`
      : `Saved, but a text of another device can be missing. ${problems.join(' ')}`;
  } catch (error) {
    const draft = await storage.getDraft(key);
    if (draftKey !== key) {
      // The text area holds another entry now. The newer text stays unseen, so the next save stops again.
      submissionStatus.textContent =
        `The entry that you left is not confirmed. Its draft is kept. Open it and submit again. ${describe(error)}`;
      return;
    }
    // The save can change the revisions that the draft continues.
    openedRevisionIds = draft?.openedRevisionIds ?? openedRevisionIds;
    if (error instanceof NewerTextError) {
      openedRevisionIds = error.entry.heads.map((head) => head.revisionId);
      await diary.acceptNewerText(key, openedRevisionIds);
      element('other-texts').replaceChildren(...otherTexts(error.entry.heads));
      submissionStatus.textContent =
        `${error.message} Edit your text below so that it includes what you want, then submit again.`;
    } else if (error instanceof UnconfirmedError) {
      submissionStatus.textContent = 'The result is not known. The draft is kept. Submit again to complete it.';
    } else {
      submissionStatus.textContent = `Failed to ${verb[0]} entry. The draft is kept. ${describe(error)}`;
    }
  } finally {
    submissionButton.disabled = false;
  }
});

element('filter-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const value = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ (element(id)).value;
  location.hash = `#viewer?limit=${value('limit')}&offset=${value('offset')}`;
});

element('export-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const value = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ (element(id)).value;
  const [toFormat, fileName, type] = {
    markdown: [toMarkdown, 'diary.md', 'text/markdown'],
    tsv: [toTsv, 'diary.tsv', 'text/tab-separated-values'],
    json: [toJson, 'diary.json', 'application/json'],
  }[/** @type {'markdown' | 'tsv' | 'json'} */ (value('format'))];
  const content = /** @type {typeof toTsv} */ (toFormat)(await storage.listEntries(), {
    createdSince: value('created-since'),
    descending: value('order') === 'descending',
  });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([content], { type: /** @type {string} */ (type) }));
  link.download = /** @type {string} */ (fileName);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
});

element('import-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = /** @type {HTMLInputElement} */ (element('import-file')).files?.[0];
  if (!diary || !file) return;
  const button = /** @type {HTMLButtonElement} */ (element('import-button'));
  button.disabled = true;
  submissionStatus.textContent = 'Importing...';
  try {
    const { imported, skipped } = await diary.importEntries(parseJson(await file.text()));
    submissionStatus.textContent = `Imported ${imported} entries. Skipped ${skipped} that exist.`;
  } catch (error) {
    submissionStatus.textContent = `Import failed. ${describe(error)} You can run it again.`;
  } finally {
    button.disabled = false;
  }
});

element('setup-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const value = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ (element(id)).value;
  const button = /** @type {HTMLButtonElement} */ (element('setup-button'));
  button.disabled = true;
  submissionStatus.textContent = 'Setting up...';
  try {
    const passphrase = value('passphrase');
    if (passphrase !== value('passphrase-again')) throw new Error('The two passphrases differ.');
    const previous = await storage.getSettings();
    const bucketName = value('bucket-name').trim();
    if (previous && previous.bucketName !== bucketName) {
      throw new Error('This device has data of another bucket. Clear the site data first.');
    }
    const keyId = value('key-id').trim();
    const signingKey = await importSigningKey(value('secret-key').trim());
    const bucket = createBucket({
      endpoint: bucketEndpoint, region: bucketRegion, bucketName, keyId, signingKey,
    });
    const { names } = await bucket.list({ prefix: 'key.json' });
    let keyFile;
    if (names.includes('key.json')) {
      keyFile = JSON.parse(new TextDecoder().decode(await bucket.get('key.json')));
    } else {
      // With a second data key, the new devices and the old ones cannot read each other's changes.
      const { prefixes } = await bucket.list({ prefix: 'changes/', delimiter: '/' });
      if (prefixes.length > 0) {
        throw new Error('The bucket has changes but no key.json. Restore the old version of key.json first.');
      }
      keyFile = await createKeyFile(passphrase);
      await bucket.put('key.json', new TextEncoder().encode(JSON.stringify(keyFile)));
    }
    const dataKey = await unlockKeyFile(keyFile, passphrase);
    const settings = { bucketName, keyId, signingKey, dataKey, deviceId: previous?.deviceId ?? crypto.randomUUID() };
    await storage.setSettings(settings);
    openDiary(settings);
    /** @type {HTMLFormElement} */ (element('setup-form')).reset();
    // Not awaited: Firefox waits for the user to answer a permission prompt.
    navigator.storage.persist().then((persisted) => {
      if (!persisted) syncStatus.textContent = 'Firefox can delete the local data. Allow persistent storage.';
    });
    // The same hash again makes no hashchange event.
    if (location.hash === '#submission') await render();
    else location.hash = '#submission';
    await sync();
  } catch (error) {
    submissionStatus.textContent = `Setup failed. ${describe(error)}`;
  } finally {
    button.disabled = false;
  }
});

async function registerServiceWorker() {
  const registration = await navigator.serviceWorker.register('service_worker.js');
  const offerReload = () => {
    // Without a controller this is the first installation, not an update.
    if (registration.waiting && navigator.serviceWorker.controller) element('update-available').hidden = false;
  };
  // The installation can start before this code runs, so the event alone is not sufficient.
  const watchInstallation = () => registration.installing?.addEventListener('statechange', offerReload);
  offerReload();
  watchInstallation();
  registration.addEventListener('updatefound', watchInstallation);
  element('reload-button').addEventListener('click', () => {
    navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
    registration.waiting?.postMessage('skipWaiting');
  });
}

element('sync-button').addEventListener('click', sync);
window.addEventListener('online', sync);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') sync();
});
window.addEventListener('hashchange', render);

const settings = await storage.getSettings();
if (settings) openDiary(settings);
await render();
registerServiceWorker();
sync();
