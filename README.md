# Tattooed Nerd Chat Bridge

A proof of concept connecting Microsoft Teams and Zoom through the clients people already use. This release packages a working two-person pilot with configurable accounts, direct chat and channel mappings, an installer, source code, tests and setup instructions.

**[Download the installer ZIP](https://github.com/cubuffs2727/tattooed-nerd-chat-bridge/raw/refs/heads/main/tattooed-nerd-chat-bridge-0.1.0.zip)** · **[Setup instructions](bridge/docs/SETUP.md)** · **[Configuration](bridge/docs/CONFIGURATION.md)**

## What this POC demonstrates

The pilot demonstrates that Teams and Zoom can exchange conversations through a bridge while people continue using their normal clients. The reusable foundation includes:

- Message delivery and supported formatting/emoji conversion between direct chats and mapped channels.
- File-reference, Office-preview, GIF and reaction handling, plus optional presence/calendar integration.
- Verified account enrollment, explicit conversation routing and durable delivery records that help prevent loops and duplicate sends. Uncertain delivery outcomes are held for review.
- OneDrive and SharePoint references that preserve the original file location and existing sharing. Preview presentation depends on the receiving platform; a usable named reference is the fallback.

The platform adapters, translation logic, delivery safeguards and isolated regression tests provide a starting point for a larger implementation. The current two-person limit is an implementation boundary of this pilot.

## Could a company support 100 or 1,000 users with this foundation?

**Yes, a company could develop a larger service from this foundation. Scaling would require substantial production engineering and validation.** Adding more email addresses to the current configuration does not enable that capacity: this release explicitly supports exactly two people, one primarily on Teams and one primarily on Zoom. Each person currently enrolls an account on both platforms.

A company would need to add:

1. **A multi-user identity and conversation directory.** Map each person's verified Microsoft and Zoom identities, primary platform, direct-chat counterparts and channel memberships. Enforce who may send and receive on every route, including membership changes and user departures.
2. **A production database and durable delivery queues.** Track message mappings, files, reactions, ordering and delivery outcomes by user and conversation. Preserve idempotence across worker crashes and restarts; ambiguous sends must not become blind retries.
3. **Managed delivery workers.** Process verified events where supported, retain bounded reconciliation/polling, and apply provider/account rate limits, backpressure and controlled retries. Partition work by conversation so parallel workers preserve ordering and avoid duplicate writes.
4. **Centralized authorization and credential management.** Securely manage per-user grants, token renewal, revocation, application certificates and onboarding/offboarding. Confirm the providers' app-distribution, account and permission requirements for the intended deployment.
5. **Reliable hosting and recovery.** Run as a managed company-hosted or cloud service with redundant components, worker ownership controls, tested backups, monitoring, alerts and clear operational ownership.
6. **Company security and operating controls.** Define tenant boundaries, audit access, retention, deletion, incident handling and support procedures appropriate to the organization.

| Deployment goal | Engineering and validation needed |
| --- | --- |
| Around 100 users | A multi-user service with a shared database, durable queue and bounded worker pool; validate representative direct chats, channel memberships, files, peak traffic and credential recovery. |
| Around 1,000 users or more | Scale worker capacity by measured traffic, partition conversation processing, validate shared storage and queue capacity, handle provider throttling, and test redundancy, sustained load and recovery. Tenant isolation is needed if serving multiple companies. |

These are architecture concepts, not measured capacity claims. User count alone does not determine load: message volume, channel fan-out, file sizes, enabled features and provider limits all matter.

## What has not been proved

This POC has **not** demonstrated capacity, delivery latency, availability or security assurance for 100 or 1,000 users. It is not a ready-to-deploy company-wide product. The published package passed **222 isolated tests** before packaging and again after extraction; those tests use fake providers and disposable state, not hundreds of real accounts or a production load test.

A company would need its own provider-policy review, feature acceptance tests, load/soak tests, failure/recovery exercises and operating targets before promising company-scale service. A new organization's actual consent policies, app availability and recipient-client behavior also require live acceptance with its own accounts.

## Install the two-person pilot with your own accounts

1. Download the installer ZIP linked above and unzip it. This supplied archive preserves executable permissions; it is different from GitHub's automatically generated source-code archive.
2. Follow the [setup guide](bridge/docs/SETUP.md). You need an always-on Mac, Node.js 22 or later, Python 3, and your own Microsoft Entra and Zoom application registrations. Optional native-image verification also needs Apple Command Line Tools.
3. Double-click **Install.command**, enter your own app IDs and account addresses, and connect both people to Microsoft and Zoom. Passwords are entered on provider sign-in pages.
4. A fresh installation stays paused until explicitly activated. Complete the [fresh client-origin acceptance checks](bridge/docs/TESTING.md) before relying on it.

The installer creates its own service, encryption key and data directory. No original pilot passwords, tokens, private certificates, message history or queues are included. No Codex, ChatGPT or browser extension is needed to operate the installed bridge.

This release supports one direct-chat mapping and up to 19 channel pairs. Only the two enrolled people's primary-platform activity is relayed. Forwarding uses polling; optional local-file transfers, presence and calendar features require additional setup and permissions.

## Documentation and source

- [Setup and app registration](bridge/docs/SETUP.md)
- [Users, direct chats, channels and file destinations](bridge/docs/CONFIGURATION.md)
- [Exact delegated permissions](bridge/docs/PERMISSIONS.md)
- [Operations, backup, credentials and recovery](bridge/docs/OPERATIONS.md)
- [Automated tests and live acceptance](bridge/docs/TESTING.md)
- [Architecture and limitations](bridge/docs/ARCHITECTURE.md)
- [Source code](bridge/src) · [Tests](bridge/test) · [Test results](bridge/TEST-RESULTS.json)

The complete self-contained package is in the bridge directory. For a source checkout:

    cd bridge
    node bin/bridge.mjs verify
    npm test

To run the installer from a GitHub source checkout, use `zsh Install.command`; the supplied installer ZIP supports double-click installation.

## Release integrity and terms

[Installer checksum](tattooed-nerd-chat-bridge-0.1.0.zip.sha256):

    e918fca9d2e0dc9e7058e17e50feb79a0417b004533b1d8019e52d6d59af29f6

This is an independent pilot, not an official Microsoft or Zoom product. See the [release notes and licensing status](bridge/RELEASE-NOTES.md); an open-source or commercial license has not been selected.
