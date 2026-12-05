# Build, download, and publish

## APK

A push to main runs **Build Android APK**. Open the repository's **Actions** tab, select its newest successful run, and download the artifact named `notification-bridge-debug-apk`. It contains `app-debug.apk`.

Debug APKs are for testing only. Before a public release, add signing in an external secret store and build a release variant; never commit a keystore or passwords.

## PWA

The **Deploy PWA to GitHub Pages** workflow packages `pwa/` and publishes it. In repository **Settings → Pages**, set the source to **GitHub Actions** once. The workflow run then shows the published HTTPS URL.

Before publishing, create `pwa/config.js` from `pwa/config.example.js` and set only the deployed GAS `/exec` URL. It contains no API key, but it is deployment-specific. Ensure `config.js` is committed only if its contents are non-sensitive.

## Required final configuration

1. Deploy GAS as described in [SETUP_GAS_ABLY.md](SETUP_GAS_ABLY.md).
2. Set the GAS URL in Android local build configuration and PWA config.
3. Enable GitHub Pages source as GitHub Actions.
4. Run both Actions workflows and check their logs.
5. Install the downloaded debug APK and execute the physical-device reliability gate.
