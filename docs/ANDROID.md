# Ledger for Android

The existing Ledger UI and financial model are packaged in Capacitor. The app has
no INTERNET permission and uses no external URL. Build: Android 35, Android 6+
(minSdk 23), Java 21, Capacitor 7.6.11 and Gradle 8.11.1. Use a current Android
System WebView for modern XLS parsing and ES modules.

## Use and data
- The Android package is `kg.ledger.personal`. Keep the package, signing key and
  increasing version code to update in place without erasing the app data.
- This APK and the website have separate storage. Export a **JSON backup** in
  the existing PWA; in the APK select **Settings → Restore from backup** and
  confirm the verified preview. An XLS is for importing new transactions, not
  for restoring the whole book. Don't erase the PWA before checking the restore.
- The Android private snapshot uses AtomicFile in the app’s no-backup directory.
  Commit checks the previous revision and write failures do not update the JS state.
  The ledger schema and the `Personal Finance` identifier inside legacy backups
  are unchanged. Android cloud backup and device transfer are disabled.
- Import uses Android's file picker via the Capacitor WebView; JSON and CSV
  exports use Android's Create Document picker. There is no automatic upload.
  Choose on-device Downloads for sensitive files. Uninstalling or clearing the
  APK's data deletes its private data; keep a separate manual JSON backup.

## Future updates using GitHub Actions
1. On the repository owner's account, store the **same** encrypted PKCS12 as the
   repository Actions secret `LEDGER_KEYSTORE_B64` and its password separately as
   `LEDGER_KEYSTORE_PASSWORD`. Do not add either to files, logs, issues or messages.
   The repository contains just the expected public SHA-256 fingerprint.
2. After the workflow is on the default branch, open **Actions → Ledger Android release
   → Run workflow**. The workflow uses Java 21 and Android SDK 35, runs tests, and
   creates a signed `Ledger` artifact containing `Ledger.apk`.
3. The workflow is manual-only and does not publish to Google Play or GitHub Releases.
   Artifacts in a public repo are not private. Only run it if you intend that audience
   to be able to access the APK.
4. Use the downloaded APK over the existing install. The version code increases per
   workflow run. A different signing certificate is rejected by the script and
   cannot update the installed app.

## Local build and signing

Follow the [build steps in the README](../README.md#сборка-android-apk).
Run commands from the repository root unless a step changes the directory.

Before Capacitor sync, [prepare-android.mjs](../scripts/prepare-android.mjs)
recreates `android-web/` from `index.html`, `manifest.json`, `js/`, `css/`,
`icons/` and `vendor/`. The native app uses bundled files and skips Service
Worker registration. The worker for Excel imports is included under `js/io/`.

If the PWA artwork changes, run `python3 scripts/make-ledger-icons.py` with
Pillow installed to regenerate the native launcher and splash images.

Set `ANDROID_HOME` to the SDK directory. Set `LEDGER_KEYSTORE` and
`LEDGER_PASSWORD_FILE` to paths outside the repository. From the repository
root, sign and verify the APK with the [signing script](../scripts/sign-android.sh).

```bash
bash scripts/sign-android.sh android/app/build/outputs/apk/release/app-release-unsigned.apk Ledger.apk
```
