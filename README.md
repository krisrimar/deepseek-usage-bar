# DeepSeek Usage Bar

A DeepSeek client for the desktop: a macOS menu bar app and a Windows system
tray app. The dot shows peak or off-peak rates right now; the title (macOS) or
tooltip (Windows) can also show balance, time left and today's spend, and the
popover adds a spend chart and per-model usage. macOS 13 or later; Windows 10
or 11.

## Credentials

Both are entered in **Settings** and stored with the platform's credential
protection — the macOS Keychain, or Windows DPAPI:

- **`sk-…` API key** — `api.deepseek.com` → API keys. Reads the balance.
- **Platform `userToken`** — `platform.deepseek.com` → DevTools → Local Storage.
  Reads usage and spend.

They are different credentials, and neither works in place of the other.

## Install (macOS)

[Releases](https://github.com/krisrimar/deepseek-usage-bar/releases) holds the
installers and their checksums. Or, from Terminal:

```sh
curl -fsSL https://github.com/krisrimar/deepseek-usage-bar/releases/latest/download/install.sh | sh
```

Updates live in **Settings → Updates**.

## Install (Windows)

Tagged releases publish two Windows artifacts alongside the macOS ones:

- **`DeepSeekUsageBar-windows-x64-setup.exe`** — a per-user installer (no
  admin rights needed; Start-menu and desktop shortcuts, uninstaller).
- **`DeepSeekUsageBar-windows-x64.zip`** — portable; extract and run the
  executable inside.

Both are unsigned for now, so Windows SmartScreen may ask you to confirm the
first run — choose **More info → Run anyway**. A SHA-256 file is published
beside each artifact.

From a checkout, with Node 24 or later:

```sh
cd windows
npm ci
npm start
```

`npm run package` builds an unpacked app in `windows/dist/win-unpacked`;
`npm run dist` builds the installer and portable zip. `npm test` runs the logic
suite and `npm run smoke` launches the app with demo figures and writes
screenshots.

The Windows app lives in the notification area next to the clock — under the
`^` overflow if Windows hides new tray icons — and has no taskbar button. Its
tooltip carries what the macOS menu bar shows; clicking the dot opens the
popover. In-app updates are macOS-only for now.

## Layout

- `Sources/DeepSeekUsageBar/` — the macOS SwiftUI app.
- `windows/` — the Windows Electron tray app.
- `shared/` — holiday calendar, pricing table and recorded API fixtures both
  platforms test against. A Windows test fails if the macOS Swift tables drift
  from them.
- `probe/` — scripts that dump DeepSeek's undocumented dashboard responses.
