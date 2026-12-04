# DeepSeek Usage Bar — Windows

The Windows build of DeepSeek Usage Bar: an Electron system-tray app that shows
DeepSeek's peak/off-peak rate tier, balance, today's spend and per-model usage.

## Where it shows up

A tray-only app, like the macOS build's menu-bar-only design:

- The **notification area** next to the clock — under the `^` overflow if
  Windows is hiding new icons. The dot is green off-peak and orange at peak
  rates.
- **Hover** the dot for the tooltip: tier plus whichever of balance, time left
  and today's spend is enabled in Settings.
- **Left-click** it for the popover; **right-click** for Open, Refresh,
  Settings and Quit.
- No taskbar button and no Start-menu entry unless you create a shortcut.

## Run it

Requires Node 24 or later.

```sh
npm ci
npm start
```

## Test it

```sh
npm test        # logic suite (peak schedule, holidays, pricing, decoding)
npm run smoke   # launches with demo figures, writes screenshots, exits
```

`npm run smoke` exercises the real tray and both windows without a credential
or a network call. Screenshots land in `smoke/`. Add `-- --smoke-theme=dark` to
force the dark theme, or `--smoke-theme=light` for light; otherwise the OS
setting is used. The desktop screenshot is best-effort and may be skipped in
remote sessions.

## Package it

```sh
npm run package   # unpacked app in dist/win-unpacked/
npm run dist      # release artifacts in dist/
npm run checksums # SHA-256 files for the two release artifacts
```

`npm run dist` builds:

| Artifact | Purpose |
|---|---|
| `DeepSeekUsageBar-windows-x64-setup.exe` | per-user NSIS installer |
| `DeepSeekUsageBar-windows-x64.zip` | portable app; extract and run |
| `…\*.sha256` | SHA-256 for each, in `shasum -c` format |

`shared/` is copied into the packaged app's `resources/shared` (the
`extraResources` entry in `electron-builder.yml`), which is where
`src/shared.js` looks in a packaged app.

The installer and portable exe are **unsigned**: Windows SmartScreen will warn
on first run until the publisher has reputation or a certificate. To sign
future releases, add `CSC_LINK` (base64 `.pfx`) and `CSC_KEY_PASSWORD` as
repository secrets; the release workflow passes them to electron-builder, which
skips signing safely when they are absent.

Tagged releases are built on `windows-latest` from the same tag as macOS and
published together (`../.github/workflows/release.yml`). In-app updates are
still not wired up; the NSIS blockmap is generated, so `electron-updater` is the
next step.

## How it fits the repository

- `src/` contains pure logic with no Electron imports (time-zone arithmetic,
  peak schedule, holidays, pricing, the DeepSeek client, formatting). `npm test`
  exercises it directly and ports the macOS test vectors.
- `main.js` owns the tray, the popover and Settings windows, the refresh clock
  and IPC. `preload.js` exposes a narrow `window.api`; the renderers have no
  Node access.
- `shared/holidays.json`, `shared/pricing.json` and `shared/api-fixtures/` are
  the data both platforms agree on. `test/shared.test.js` parses the macOS Swift
  tables and fails if they drift from the JSON.
- Credentials are encrypted with Windows DPAPI through Electron's
  `safeStorage` and written to `credentials.json` in the app's user-data
  directory. Preferences (range, tooltip items) live in `prefs.json` beside it.
  If DPAPI is unavailable in a session, Settings says the value is stored
  unencrypted rather than pretending otherwise.
- The version in `package.json` tracks the macOS product version; both apps are
  released together.

## Differences from the macOS app

| macOS | Windows |
|---|---|
| Menu bar text beside the dot | Tooltip on hover (no text on the icon) |
| Keychain | DPAPI via `safeStorage` |
| SwiftUI popover, Swift Charts | HTML/SVG popover in an Electron window |
| Swift Package-less `swiftc` build | Electron + `npm` |
| In-app updates | Not yet |
| `defaults` preferences | `prefs.json` |
