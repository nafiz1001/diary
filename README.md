# Diary

A Progressive Web App made of the static files in `app/`. Each save encrypts one entry, uploads it to a Backblaze B2
bucket and waits for the confirmation. Each device keeps a copy of all entries for offline reading. There is no server
code and no database server.

## Limits

- You cannot save without a network. You can read all downloaded entries and write a draft.
- **If you lose the passphrase and all devices, the diary is lost.**
- The app does not encrypt the data on the device. Use disk encryption and a screen lock.
- Backblaze can see the number, size and time of changes, and the number of devices.
- All GitHub Pages sites of the account share one origin and can read the diary data in the browser. Publish only
  trusted sites there. A person who controls the GitHub account can change the app and capture the passphrase, so use
  two-factor authentication.

## Data format

| Object | Content |
|---|---|
| `key.json` | A list of unlock methods. The only type is `passphrase`: PBKDF2-SHA256 parameters, and the data key encrypted with AES-256-GCM |
| `changes/<device id>/<number>` | One encrypted change. The number has 8 digits and increases by one for each change of that device |

- `key.json` holds `salt`, `iv`, `wrappedDataKey` (all base64) and `iterations`.
- A change object is a 12-byte IV, then the AES-256-GCM ciphertext. The additional authenticated data is the object name
  in UTF-8.
- The decrypted change is JSON: `{"version": 1, "revisions": [...]}`. Each revision has `version`, `entryId`,
  `revisionId`, `previousRevisionIds`, `createdAt`, `changedAt` (both UTC) and `text`.
- The current text of an entry is the revision that no other revision lists in `previousRevisionIds`. Two or more such
  revisions are a conflict.
- The app never edits or deletes a change object.

## Bucket

Create the bucket in the B2 web console:

| Setting | Value |
|---|---|
| Visibility | Private |
| Object Lock | Disabled |
| Lifecycle | Keep all versions |
| Default encryption | Optional (the app encrypts before the upload) |

Object Lock is off because a key without `deleteFiles` already protects old versions, and a retention period prevents
cleanup. Set a spending cap of $0 in the account if the account permits it.

The region is `ca-east-006`. To use another region, change `app/bucket_config.js` and the
`Content-Security-Policy` in `app/index.html`.

The other steps need the B2 command line tool and the master key:

```bash
nix shell nixpkgs#backblaze-b2
backblaze-b2 account authorize
```

Set the CORS rule. It permits only the published app:

```bash
backblaze-b2 bucket update --cors-rules '[{"corsRuleName":"diary-app","allowedOrigins":["https://nafiz1001.github.io"],"allowedOperations":["s3_get","s3_put","s3_head"],"maxAgeSeconds":3600}]' <bucket> allPrivate
```

Create one key for each device, without `deleteFiles`. The command prints the key id, then the application key. Put
both in your password manager.

```bash
backblaze-b2 key create --bucket <bucket> diary-<device> listFiles,readFiles,writeFiles
```

Then remove the master key from the computer:

```bash
backblaze-b2 account clear
```

## Publish

Set up the repository one time, in the GitHub settings:

1. Under Pages, set the source to "GitHub Actions".
2. Under General, select "Allow auto-merge".
3. Under Rules, add an active branch ruleset for the default branch. Require the status check `test`. Do not require
   `test / test`: it runs only after the merge, so a pull request that requires it never merges.

Change `main` only through pull requests:

1. Push a branch and open a pull request.
2. Select "Enable auto-merge". GitHub merges the pull request when the tests pass.
3. If `app/` changed, the workflow `publish_app.yml` runs all tests again, then publishes only `app/`. If a test fails,
   it publishes nothing.

## Set up a device

1. Generate a random passphrase of at least 20 characters in your password manager. Use it for all devices.
2. Open <https://nafiz1001.github.io/diary/> in Firefox.
3. Enter the bucket name, the key id and application key of this device, and the passphrase. The first device creates
   `key.json` in the bucket. Other devices read it.
4. If Firefox asks, permit persistent storage.
5. On Android, install the app from the Firefox menu. On Linux, use a normal tab.

## Lost device

Delete the key of that device in the B2 web console, under Application Keys. The lost device keeps its copy of the
entries, so its protection is its disk encryption and screen lock.

## Update

Merge a pull request with the change (see [Publish](#publish)). When the app shows "Update available", select "Reload".
The draft stays.

The bottom of the page shows the commit hash of the version that runs, with a link to the commit. To find the latest
published commit, open the newest successful "Publish the app" run on GitHub. The newest commit on `main` can be
different, because a commit that does not change the app is not published.

## Backup

Select Export, then the format `diary.json`, with no date. The file contains readable text, so keep it on an encrypted
disk. The Import button reads this file and ignores entries that exist.

## Move from the old database

```bash
python3 export_sqlite_entries.py sqlite.db diary_entries.json
```

Import `diary_entries.json` in the app. Compare the entry count and some entries. Then delete the JSON file and the old
database.

## Development

1. Run `direnv allow`, and start editors and Claude from that shell.
2. Run `nix run` to serve the app at <http://localhost:8420/>. This is another origin than the published app, so it
   needs its own setup, and its address in the CORS rule.

Tests (each pull request also runs all of them on GitHub):

```bash
# Builds the app files, and runs the unit tests, the type check and the test of the migration script.
nix flake check --print-build-logs
```

```bash
# Runs the app in Firefox without a window, against a local test bucket.
python3 tests/browser_test.py
```

```bash
# Runs only the unit tests.
node --test 'tests/*.test.mjs'
```
