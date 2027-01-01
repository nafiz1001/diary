import { importSigningKey, createBucket, presignUrl, parseXml, childText } from "./bucket.js";

const output = document.getElementById("output");

function report(line) {
  output.textContent += `${line}\n`;
}

function withStore(mode, action) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("diary_feasibility_check", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("settings");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const transaction = open.result.transaction("settings", mode);
      const request = action(transaction.objectStore("settings"));
      transaction.oncomplete = () => { open.result.close(); resolve(request.result); };
      transaction.onerror = () => reject(transaction.error);
    };
  });
}

async function check(title, action) {
  try {
    const detail = await action();
    report(`PASS  ${title}${detail ? ` (${detail})` : ""}`);
  } catch (error) {
    report(`FAIL  ${title}: ${error.message}`);
  }
}

function expectEqual(actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

async function listVersions(settings, prefix) {
  const url = await presignUrl({
    ...settings, method: "GET", url: `${settings.endpoint}/${settings.bucketName}`,
    query: { versions: "", prefix },
  });
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`list versions failed: ${response.status}`);
  return Array.from(parseXml(await response.text()).getElementsByTagName("Version"), (version) => ({
    name: childText(version, "Key"),
    versionId: childText(version, "VersionId"),
  }));
}

async function runChecks(stored) {
  const settings = { ...stored, endpoint: `https://s3.${stored.region}.backblazeb2.com` };
  const bucket = createBucket(settings);
  const folder = `check-${Date.now()}/`;
  const first = `${folder}device-a/000001`;
  const second = `${folder}device-a/000002`;
  const other = `${folder}device-b/000001`;
  const bytes = crypto.getRandomValues(new Uint8Array(64));
  report(`Page origin: ${location.origin}`);
  report(`Region: ${settings.region}, bucket: ${settings.bucketName}`);
  report(`Key id length: ${settings.keyId.length}, application key length: ${settings.secretKeyLength}`);

  await check("The stored signing key is non-extractable", async () => {
    expectEqual(settings.signingKey.extractable, false);
  });
  await check("Put", async () => {
    for (const name of [first, second, other]) await bucket.put(name, bytes);
  });
  await check("Get returns the same bytes", async () => {
    expectEqual(Array.from(await bucket.get(first)), Array.from(bytes));
  });
  await check("List with prefix", async () => {
    expectEqual((await bucket.list({ prefix: folder })).names, [first, second, other]);
  });
  await check("List with delimiter", async () => {
    expectEqual((await bucket.list({ prefix: folder, delimiter: "/" })).prefixes,
      [`${folder}device-a/`, `${folder}device-b/`]);
  });
  await check("List with start-after", async () => {
    expectEqual((await bucket.list({ prefix: `${folder}device-a/`, startAfter: first })).names, [second]);
  });
  await check("A key without deleteFiles cannot remove a version", async () => {
    await bucket.put(first, crypto.getRandomValues(new Uint8Array(8)));
    const versions = (await listVersions(settings, first));
    if (versions.length < 2) throw new Error(`the bucket kept ${versions.length} version, expected 2`);
    const target = versions[versions.length - 1];
    const url = await presignUrl({
      ...settings, method: "DELETE", url: `${settings.endpoint}/${settings.bucketName}/${target.name}`,
      query: { versionId: target.versionId },
    });
    let response;
    try {
      response = await fetch(url, { method: "DELETE" });
    } catch {
      throw new Error("the browser blocked DELETE. Add s3_delete to the CORS rule of the TEST bucket");
    }
    if (response.ok) throw new Error("DANGER: the key deleted a version");
    const remaining = await listVersions(settings, first);
    expectEqual(remaining.length, versions.length);
    return `delete refused with ${response.status}`;
  });
  report("Done.");
}

function reportPage() {
  const displayMode = matchMedia("(display-mode: standalone)").matches ? "own window" : "browser tab";
  report(`Page opens as: ${displayMode}`);
  report(`Network: ${navigator.onLine ? "online" : "offline"}`);
}

async function run(getSettings) {
  output.textContent = "";
  reportPage();
  try {
    const settings = await getSettings();
    if (!settings) {
      report("No stored key. Fill in the form.");
      return;
    }
    await runChecks(settings);
  } catch (error) {
    report(`FAIL  ${error.message}`);
  }
}

document.getElementById("settings").addEventListener("submit", (event) => {
  event.preventDefault();
  run(async () => {
    const value = (id) => document.getElementById(id).value.trim();
    const settings = {
      region: value("region"),
      bucketName: value("bucketName"),
      keyId: value("keyId"),
      signingKey: await importSigningKey(value("secretKey")),
      secretKeyLength: value("secretKey").length,
    };
    document.getElementById("secretKey").value = "";
    await withStore("readwrite", (store) => store.put(settings, "bucket"));
    return settings;
  });
});

document.getElementById("runStored").addEventListener("click", () => {
  run(() => withStore("readonly", (store) => store.get("bucket")));
});

document.getElementById("forget").addEventListener("click", async () => {
  await withStore("readwrite", (store) => store.delete("bucket"));
  output.textContent = "The stored key is removed.\n";
});

reportPage();
navigator.serviceWorker?.register("service_worker.js").then(
  () => report("Service worker registered."),
  (error) => report(`FAIL  service worker: ${error.message}`),
);
