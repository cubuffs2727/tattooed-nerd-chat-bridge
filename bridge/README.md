# Tattooed Nerd Chat Bridge — 0.1.0

A privately installed Teams–Zoom bridge for two people: one primarily uses Teams, the other Zoom. Both people enroll an account on each platform. Configure their own addresses and pair their direct chat and up to 19 channel pairs. They continue using ordinary Teams and Zoom clients after setup.

This is a private pilot distribution derived from the working bridge. It is a separate installation with its own application registrations, credentials, service, encryption key and message receipts. No original accounts, passwords, tokens, certificates, message history or queues are included.

## Start here

1. Use an always-on Mac with Node.js 22 or later, Python 3 at `/usr/bin/python3`, and Apple Command Line Tools when native JPEG verification is enabled. No npm dependencies need downloading. See [requirements and setup](docs/SETUP.md).
2. Create your own Microsoft Entra and Zoom applications following the setup guide. Record your tenant/client IDs, and add the documented callback URLs.
3. Double-click **Install.command**, or run `node bin/bridge.mjs configure` in Terminal. Enter your own app IDs and the two people’s Microsoft and Zoom addresses. Passwords are entered only on the providers’ sign-in pages.
4. The installer places its own background service under `com.tattooednerd.chatbridge` and opens no forwarding automatically on a fresh installation. Open **http://127.0.0.1:4487** on the installation Mac.
5. Upload the newly generated **public** Microsoft certificate to your Entra app, save your own Zoom client secret on the local setup page, then connect both users to both platforms, one sign-in at a time.
6. Activate the configured bridge and send fresh test messages. Complete the [acceptance checks](docs/TESTING.md) using both recipients’ actual clients.

The default setup page is available only on the installation Mac. No public tunnel, LAN listener, browser extension, ChatGPT or Codex is required for operation. The host Mac must remain awake and its service account logged in.

## What this release supports

| Feature | Behavior |
| --- | --- |
| Direct and channel messages | Fresh messages, supported formatting, emoji and mapped threaded replies |
| Reactions | Add/change/remove, with each person’s primary platform authoritative |
| OneDrive / SharePoint Office files | Preserve originals and sharing; Teams reference cards, Zoom thumbnail images plus named original links when available |
| Giphy | Inline presentation where the source and app permissions support it; reference fallback otherwise |
| Local uploads | Zoom → Teams: a bounded binary transfer to the configured existing Microsoft folder, or inline supported images. Teams → Zoom: preserve the Microsoft 365 reference exposed by Teams; Office previews where available |
| Presence and calendar priority | Optional; requires both backup accounts, permissions and signed-in backup clients for the tested presence scenario |

Forwarding and reactions use polling in this distribution. This release does not advertise instant delivery or ship the old experimental push/subscription workers. Uncertain sends are held for review; deleting receipts or retrying them blindly can create duplicates.

## Configuration and operation

- [Complete setup](docs/SETUP.md)
- [Users, direct chats and channels](docs/CONFIGURATION.md)
- [Permissions and account boundaries](docs/PERMISSIONS.md)
- [Start, pause, back up, update and recover](docs/OPERATIONS.md)
- [Tests and recipient acceptance checks](docs/TESTING.md)
- [Architecture and limitations](docs/ARCHITECTURE.md)
- [Release and licensing status](RELEASE-NOTES.md)

Useful commands, run from the unzipped package:

```sh
node bin/bridge.mjs configure
node bin/bridge.mjs check
node bin/bridge.mjs certificate
node bin/bridge.mjs serve
```

Use `--config "/absolute/path/config.json"` to select a different configuration. The default is `~/Library/Application Support/Tattooed Nerd Chat Bridge/config.json`. Stop a foreground `serve` with Control-C before installing the background service on that same port.

```sh
node bin/bridge.mjs install
node bin/bridge.mjs discover
node bin/bridge.mjs verify
npm test
```

`check`, `verify`, and the automated tests do not call live providers. `discover` makes authenticated reads using accounts you have explicitly enrolled. `install` prepares local files and installs its own LaunchAgent; it does not consent to account access or activate a fresh bridge.
