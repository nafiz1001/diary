Started: 2027-01-01T13:29:49-05:00

# Make the diary a Progressive Web App with an encrypted bucket

This plan replaces `PLAN.md` (2026-12-31).

## Context

The diary is a FastAPI app with a local SQLite database. The user wants no idle compute, few moving parts, and no provider that can read the entries. The user has Firefox on Linux and Android.

Result: the diary becomes a Progressive Web App (PWA) made of static files. Each save encrypts one entry, uploads it to a storage bucket and waits for the confirmation. Each device keeps a full copy for offline reading. There is no server code and no database server.

## Changes from the previous plan

| Subject | Before | Now |
|---|---|---|
| Save | Local save, then a queue uploads later | One entry at a time. The save is complete only after the bucket confirms it |
| Save without a network | Accepted | Fails. The text stays as a local draft |
| PWA | Service worker only | Web app manifest, icons and service worker |
| Edit conflict | One previous revision id, so a conflict never clears | A list of previous revision ids. The save checks for newer text first |
| Wrong device clock | Can hide a newer edit | Replaced revisions are ignored before times are compared |
| CSP | Conflicts with a free endpoint field in setup | The B2 region endpoint is fixed in the app files |
| `/diary.tsv` and `/export/` URLs | Not mentioned | Removed. Export is a button only (confirmed by the user) |
| Timezone | Fixed America/Montreal | Stored in UTC, shown in the local timezone of the device |
| Tools | `nix shell`, which fails in the Claude sandbox | A project flake with a dev shell. Claude starts from that shell |
| Migration ids | Not specified | Calculated from the old id, so a second export gives the same ids |

## Decisions

1. **Bucket: Backblaze B2.** It keeps old versions by default. A key without `deleteFiles` cannot permanently delete a version.
   - Expected cost: $0 per year. The diary needs about 1 to 2 MB (estimate from 424K and 2,052 rows). The first 10 GB, and the upload, download and list requests, are free (pricing pages read on 2027-01-01).
   - Set a spending cap of $0 in the B2 account if the account permits it.
2. **App files: GitHub Pages.** The page is public, but it contains no entries, passphrase or bucket key.
   - A person who controls the GitHub account can change the code and capture the passphrase. Use two-factor authentication.
   - All Pages sites of the account share the origin `nafiz1001.github.io` and can read the diary storage in the browser. Publish only trusted sites there.
   - A free GitHub plan needs a public repository for Pages. If the repository must stay private, use Cloudflare Pages.
3. **Unlock: a random passphrase from Bitwarden, one time for each device.** The key file permits other unlock methods later.
4. **The Python app is removed** after the migration.

## Limits

- You cannot save without a network. You can read all downloaded entries and write a draft.
- Firefox on Android: the app is installed from the Firefox menu. Step 2 checks whether it opens in its own window.
- Firefox on Linux: Mozilla documents list web app support, but it is off by default and users report problems. Use a normal tab. All functions work there.
- The app does not encrypt local data, which includes the draft. Use disk encryption and a screen lock.
- If Firefox deletes the site data, only the draft and the setup are lost. Saved entries come back from the bucket.
- **If you lose the passphrase and all devices, the diary is lost.**
- Backblaze can see the number, size and time of changes, and the number of devices.

## Design

### Bucket layout
| Object | Content |
|---|---|
| `key.json` | A list of unlock methods. Each one contains its type, its parameters and the data key, encrypted by that method. This plan implements only `passphrase` |
| `changes/<device id>/<sequence number>` | One encrypted change with a list of revisions. A save writes one revision. An import writes many |

- The app never edits a change object. The device id is random. The sequence number has zero padding and increases by one.
- A revision contains: format version, entry id (UUID), revision id, list of previous revision ids, `created_at`, `changed_at`, text.
- Times are UTC text with six decimal places. This keeps the precision of the old database and sorts correctly.

### Save
The button stays disabled until the save ends, as in `static/js/main.js`. A Web Lock permits one save at a time across tabs.

1. Keep the text as a local draft.
2. If an earlier object is not confirmed, upload the same bytes to the same name again. Continue only after it is confirmed.
3. Pull. If the pull fails, stop. Show "Failed to submit entry." and keep the draft.
4. For an update, compare with the revision that the user opened. If a newer one exists, stop and show its text. The user edits the draft and saves again.
5. Encrypt the entry. Store the encrypted object locally as "not confirmed".
6. Upload it and wait for the response. Use a timeout of 30 seconds.
7. After confirmation, in one IndexedDB transaction: store the entry, increase the sequence number, and delete the draft and the "not confirmed" object. Show the success message.
8. If the upload fails or has no response, show that the result is not known. Keep the draft and the object. Step 2 completes it at the next save.

If step 2 confirms an object with the same text as the draft, the save is complete. If the draft has different text, save it as a new revision of the same entry. Thus a lost response does not make a duplicate entry.

### Pull
- Run it at open, when the page becomes visible, when the network returns, before each save, and from a "Sync" button.
- List the device folders. For each other device, list only the names after the last known number (`start-after`). Download only these objects.
- If a number is missing or a decryption fails, stop for that device and show an error. Do not skip.
- Show the revision that no other revision replaces. If there are two or more, show the newest `changed_at` first and mark a conflict. Show the other texts also. The next update lists all of them as previous, which clears the conflict.

### Encryption
- Use WebCrypto only: a random AES-256-GCM data key and a random 12-byte IV for each object. The object name is authenticated data, so the provider cannot swap objects.
- PBKDF2-SHA256 with 600,000 iterations protects the data key. The passphrase has a minimum of 20 characters.
- After setup, store the data key and the bucket signing key as non-extractable `CryptoKey` objects.

### PWA
- `manifest.webmanifest`: `name`, `short_name`, `id`, `start_url` and `scope` with relative paths, `display: standalone`, colors, and PNG icons of 192 and 512 pixels, with one maskable icon.
- The service worker stores all app files under one version name and serves them without a network. It never stores bucket responses.
- When a new version is ready, show "Update available" with a reload button. Do not reload automatically.

## Steps

### 1. Branch and Nix configuration
1. Run `git fetch origin`. Create branch `browser-only-diary` from `origin/main` with `--no-track`.
2. Replace the text of `PLAN.md` with this plan.
3. Add `flake.nix` for `x86_64-linux`, with the input `github:NixOS/nixpkgs/nixos-26.11` (the same as `os-config`):

   | Output | Purpose |
   |---|---|
   | `devShells.default` | All tools for development, tests and Claude |
   | `packages.default` | The files of `app/` as a Nix package |
   | `apps.default` | `nix run` serves that package on `127.0.0.1` with a fixed port. It needs no other service |

   Tools in `devShells.default`:
   - Node: runs `node --test`, the local test bucket server and syntax checks.
   - Firefox, `geckodriver` and Python with `selenium`: browser tests without a window.
   - Python packages of the old app (`fastapi`, `jinja2`, `python-multipart`, `sqlmodel`, `uvicorn`, `httpx`): run the old app and compare the exports. Remove them in step 5.
   - ImageMagick: makes the PNG icons. `nixfmt` and `nixd`: format and check Nix files.
4. In `.gitignore`, remove `.envrc` and add `.direnv/` and `result`.
5. The user does these actions, because the Claude sandbox cannot use the Nix daemon and protects `.envrc`:
   1. Create `.envrc` with the line `use flake`.
   2. Run `git add flake.nix .envrc`. Nix ignores files that Git does not know.
   3. Run `direnv allow`. This also creates `flake.lock`.
   4. Start a new Claude session from that shell. Claude then has all tools on `PATH`.
6. In the new session, check that `node`, `python3`, `geckodriver` and `firefox` are on `PATH`. Check that Firefox starts without a window in the sandbox. If it does not start, the user runs the browser tests.

Notes:
- Claude does not run `nix` commands. If a tool is missing, add it to `flake.nix`, then ask the user to reload the shell and restart Claude.
- In the sandbox, a server is visible only to the same command. Start the test server and the test in one script.
- GitHub Pages stays the normal way to use the app. `nix run` is for development and as a local fallback. Its address is a different origin, so Firefox treats it as a separate device with its own setup. Add its address to the CORS rule only if you use it.

### 2. Feasibility check (stop if it fails)
Make a temporary page and use an empty test bucket. The user enters the key in the page and does not give it to Claude. Check in Firefox on Linux and Android:
- List, get and put with a SigV4 signature in the URL query, with the CORS rule active.
- `prefix`, `delimiter` and `start-after`. The documents found do not confirm `start-after` for B2. If only `start-after` fails, get the next numbers directly until one is absent.
- A non-extractable `CryptoKey` stays in IndexedDB after a restart.
- A key without `deleteFiles` cannot remove a version.
- Android: the page installs from the `/diary/` path and opens without a network. Record if it has its own window.

Use `localhost` for Linux. Android needs HTTPS, so ask the user before you push and publish the temporary page. If B2 fails, stop and discuss Cloudflare R2, which has no versioning in its S3 API.

### 3. App files, in `app/`
| File | Purpose |
|---|---|
| `index.html` | One page with setup, submission, viewer, update and export views, from `templates/` |
| `style.css` | From `static/css/style.css`. Includes the inline style of the viewer table |
| `main.js` | Views and events |
| `encryption.js` | Derive, wrap, unwrap, encrypt, decrypt |
| `bucket.js` | Signed list, get and put |
| `local_storage.js` | IndexedDB stores: entries, draft, object that is not confirmed, settings, last known sequence numbers |
| `sync.js` | Save, pull, merge and conflict detection. No DOM access |
| `export_formats.js` | TSV, Markdown and JSON |
| `service_worker.js`, `manifest.webmanifest`, `icons/` | PWA |

- Add `.github/workflows/publish_app.yml`. It publishes only `app/` after a push to `main`. Use the official Pages actions, pinned to commit hashes.
- Use relative URLs. Use no framework, build step or external library.
- Write entry text with `textContent` or `value`, never `innerHTML`.
- Add a CSP `<meta>` tag. Permit scripts, styles, images, manifest and worker only from the app. Permit connections only to the app and the fixed B2 region endpoint. Ask the user for the region.
- Setup asks for bucket, key id, key and passphrase. The first device creates `key.json`. Other devices read it.
- Call `navigator.storage.persist()` in setup. Show a warning if Firefox refuses.
- Keep the viewer date format, limit and offset.
- Store all times in UTC. Show them in the local timezone of the device, not in a fixed America/Montreal timezone. Use the local timezone also for the "Created since" date and for the times in TSV and Markdown exports. The JSON export keeps UTC.
- For a device in the America/Montreal timezone, TSV and Markdown output must equal the Python output: the same escapes, `-0500` offset format, and for TSV the CRLF line ends and CSV quotes.

### 4. Migration
- Add `export_sqlite_entries.py`, with the Python standard library only. It opens the database read-only, writes a JSON file and prints only the entry count. It calculates each entry id and revision id with UUIDv5 from the old id and `created_at`.
- The app imports and exports this JSON format. Import puts many entries in each change object and ignores entry ids that exist.
- The user runs this. Claude does not open the database or the JSON file.

### 5. Remove the old app
After the user confirms the migration, remove `main.py`, `models.py`, `templates/`, `static/`, `pyproject.toml`, `uv.lock`, `requirements.prod.txt`, `.python-version`, the FastAPI entry in `.vscode/launch.json`, and the Python packages of the old app in `flake.nix`.

### 6. `README.md`
Write the development setup (`direnv allow`, start Claude from the dev shell, `nix run`), the bucket setup (private bucket, CORS rule only for `https://nafiz1001.github.io`, one key for each device with list, read and write), Pages setup, device setup and installation, lost device (revoke its key), update and backup steps.

## Verification

Use only invented entries. Use the tools of `devShells.default`. For browser tests, use a local test bucket server in `tests/`. It checks signatures, sends CORS headers, and serves the app with the local endpoint in the CSP.

0. The user runs `nix flake check`, `nix build` and `nix run`. The app must open at the local address.

1. Run `node --test` on:
   - Encryption: Unicode and empty text. A wrong passphrase, changed bytes and a swapped object name must fail.
   - Signatures: compare with the published AWS SigV4 examples.
   - Save with an in-memory bucket: no network, lost response then the same text, lost response then different text, newer text on another device.
   - Pull with two or three devices: conflict and its removal, wrong clock, missing number, new device, import run two times.
   - Export: run with `TZ=America/Montreal` and compare with the output of the current Python code. Include dates before and after a daylight saving change.
   - Timezone: run with a second `TZ` value. The shown times must change and the stored UTC times must not.
2. Firefox on Linux: setup, add, update, view, export, two tabs, no CSP errors. Without a network: open, read, and a failed save that keeps the draft after a restart.
3. Publish a changed app version. The update message must appear, and the draft must stay after the reload.
4. Search the test bucket objects for the invented text. There must be no match.
5. The user tests Android: install, setup, a failed save in airplane mode, then a save that appears on Linux.
6. Network panel: one save causes one upload, and the other device downloads only that object.
7. After the real migration, compare the entry count and some entries before the user deletes the old database and the JSON file.

Remove the test bucket, its key and temporary files afterward. Commit only when asked.
