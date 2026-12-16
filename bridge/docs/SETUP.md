# Fresh installation with your own accounts

## Requirements

- An always-on Mac and an account that remains logged in. The installer uses a per-user LaunchAgent, which starts at login and restarts the process after a crash. It is not a boot-time system daemon.
- [Node.js 22 or later](https://nodejs.org/en/download). The package has no third-party npm dependencies.
- Python 3 at `/usr/bin/python3` for supported rich-text conversion. On a Mac without the Apple developer tools, install Apple Command Line Tools through Apple’s normal installation process. Swift from those tools is additionally needed for native JPEG verification.
- Two work/school Microsoft accounts with Teams in the configured Microsoft tenant, and two usable Zoom accounts. Each person needs a corresponding account on the other platform. Microsoft and Zoom email addresses may differ.
- Permission to register/configure an Entra app and a user-managed Zoom app. Your administrator may need to approve delegated permissions. The app must be available to both Zoom users; distributing an app outside its owner’s Zoom account may require Zoom’s separate distribution/approval process.
- For Microsoft 365 files, both people must already have access to the originals. For Zoom local-file transfers, an existing writable Microsoft folder must already be accessible to both people.

The installer has been exercised on macOS using isolated accounts/state and fake provider responses. A new organization’s actual consent policy, app availability and recipient clients must be checked during its own acceptance test. Intel macOS and other operating systems have not received separate live validation.

## 1. Unzip and verify

Keep the supplied archive checksum with your handoff. From the unzipped directory run:

```sh
node bin/bridge.mjs verify
```

The manifest detects missing, changed or extra files in the release. It is an integrity check, not a digital signature establishing the publisher’s identity. Obtain the archive/checksum from the person who supplied this pilot.

## 2. Create a Microsoft Entra app

1. In **Microsoft Entra admin center → App registrations → New registration**, create an application for your organization. Use the single-tenant account option for this release.
2. Record **Application (client) ID** and **Directory (tenant) ID**.
3. Configure a **Web** redirect URI matching your local setup origin exactly:

   `http://127.0.0.1:4487/auth/microsoft/callback`

   Microsoft documents that HTTP `127.0.0.1` redirects may need adding through the application manifest rather than the normal address field. In the current Graph-format manifest, set the entry in `web.redirectUris`; older manifest views expose `replyUrlsWithType` with type `Web`. Preserve all unrelated manifest settings. Use Microsoft’s [redirect URI guidance](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url) if the portal rejects the address. Alternatively configure `http://localhost:4487` as the package origin and register its exact callback consistently for both providers.
4. Under **API permissions → Add a permission → Microsoft Graph → Delegated permissions**, add the permissions listed in [PERMISSIONS.md](PERMISSIONS.md) for your enabled features. Use delegated permissions, not application-wide message access.
5. Follow your organization’s approval process if a permission requires an administrator. This package does not submit tenant-wide consent. Do not select an organization-wide grant simply to work around a sign-in error without the administrator’s approval.
6. You will upload your new public certificate after the installer creates it. Do not create or copy a Microsoft password into configuration.

## 3. Create a Zoom app

1. In [Zoom App Marketplace](https://marketplace.zoom.us/), open **Develop → Build App** and create a **General App** using **User-managed** access.
2. Use your own Development credentials for the private pilot. Record its **Client ID** and **Client Secret**. The default package configuration uses confidential OAuth with PKCE.
3. Register the OAuth redirect and allow-list entry exactly:

   `http://127.0.0.1:4487/auth/zoom/callback`

4. Enable the app’s PKCE support. Zoom documents [loopback redirect support for PKCE-enabled clients](https://developers.zoom.us/changelog/platform/pkce-loopback/). If a portal setting or app type does not permit this combination, stop and correct the app configuration; do not bypass the callback precheck or replace TLS checks.
5. Add the non-admin scopes in [PERMISSIONS.md](PERMISSIONS.md). Configure the app to allow both intended users to install it. An account owner may need to approve app use in Marketplace app management.
6. Do not check shared-access permissions unless your organization separately intends that broader access. This bridge does not require them.

Loopback callbacks are intended for this local private pilot. A published Marketplace product needs an appropriate production hosting, callback and app-review plan. See [Zoom OAuth information](https://developers.zoom.us/docs/build-flow/basic-info/oauth-info/).

## 4. Configure and install

Double-click **Install.command**. The wizard asks for your app IDs, account addresses and any known channel IDs. It does not ask for account passwords. If Node is unavailable, install it from the official source first.

For a Terminal workflow:

```sh
node bin/bridge.mjs configure
node bin/bridge.mjs check
node bin/bridge.mjs install
```

The installer copies the verified release into its own application-support directory, creates a fresh private data directory/encryption key and Microsoft certificate, and installs `com.tattooednerd.chatbridge`. Existing services and other bridge directories are not migrated or modified. An existing conflicting installation stops the installer for operator review.

The default configuration enables direct messaging, reactions, Giphy and Office previews. Presence, calendar overrides and local binary-file transfers are off until configured. Enable them in the configuration **before account consent**, or pause and reconnect the users after changing the required permissions.

## 5. Finish app registration and sign in

1. Open **http://127.0.0.1:4487** in a native browser on the installation Mac.
2. In Entra, go to your app’s **Certificates & secrets → Certificates → Upload certificate**. Upload the public certificate downloaded from the local setup page, or select:

   `~/Library/Application Support/Tattooed Nerd Chat Bridge/Microsoft-Bridge-Public.cer`

   This is an OAuth app-authentication certificate, not a browser TLS trust certificate. Its private key stays in the new installation’s private data directory. Never upload the private key.
3. On the local setup page, save your own Zoom app client secret. It is encrypted in that installation and is not displayed again. If you explicitly configured PKCE/public mode instead, the secret form is omitted.
4. For the first configured person, connect Microsoft and Zoom. Check the displayed account before accepting each provider’s requested delegated access. Then do the same for the second person. Complete one browser sign-in at a time.
5. The callback verifies browser state, PKCE, requested scopes, provider profile and the exact configured email. Reconnecting an existing account must retain its enrolled immutable ID. A failed verification leaves forwarding paused and does not replace the verified account.

## 6. Configure channels and local files, if needed

See [CONFIGURATION.md](CONFIGURATION.md). Use the discovery command only after signing in with channel-discovery permissions. It reads available team/channel IDs; it does not create channels or add people.

For local-file transfers, set an existing drive/folder and owner. Run `node bin/bridge.mjs build-native` after installing the Apple Swift compiler. Both recipients’ existing folder access is checked; the bridge does not add sharing permissions.

## 7. Activate and prove delivery

Choose **Activate / resume configured bridge** on the setup page. If `teams.chatId` is `null`, this explicit activation may create or obtain the two-person Teams chat. Its membership must match the enrolled pair. Existing channels are used as configured.

A fresh setup starts from its activation time. It does not read/replay prior chat history as new traffic. Run the fresh client-origin checks in [TESTING.md](TESTING.md) and verify the receiving person can open every test file. Account sign-in or a successful send response alone is not acceptance proof.
