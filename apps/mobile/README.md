# Termi for iOS and Android

A small [Capacitor](https://capacitorjs.com/) app that opens your Termi deployment in a WebView, as `apps/electron` does on the desktop. A web update reaches it without a new release. It has no local terminal.

You may not need it: Termi installs from the browser (Android: the install button; iOS: Safari → Share → Add to Home Screen). For a Google Play listing, [PWABuilder](https://www.pwabuilder.com/) packages the installed web app without this project; put your signing key's SHA-256 fingerprint in `apps/web/public/.well-known/assetlinks.json`.

## Build

You need Xcode and CocoaPods for iOS, or Android Studio and JDK 17 for Android. From the repository root, after `npm install`:

```bash
# Once per platform; the address is built into the app
TERMI_REMOTE_URL=https://termi.example.com npm run mobile:add:ios
TERMI_REMOTE_URL=https://termi.example.com npm run mobile:add:android

npm run mobile:sync            # after changing config or plugins
npm run mobile:open:ios        # run, sign and archive in Xcode
npm run mobile:open:android    # or in Android Studio
```

The address comes from `TERMI_REMOTE_URL`, then `build-config.json` (written by the commands above), then `https://termi.run`. The Android emulator reaches your own machine at `http://10.0.2.2:22080`.

Status bar and back button are handled by `apps/web/src/components/pwa/CapacitorBridge.tsx`. Apple rejects apps that only wrap a website (guideline 4.2), so add something native, such as push notifications, before submitting to the App Store.
