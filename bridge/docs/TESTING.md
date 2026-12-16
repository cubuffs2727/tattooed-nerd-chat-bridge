# Tests and recipient acceptance

## Automated tests

From an unmodified release:

```sh
npm test
```

The preload creates temporary synthetic accounts/state and prohibits real provider networking and listeners. Installer tests use a fake home and mocked service controls. Certificate tests generate disposable local keys and verify the signature locally. They do not install a real LaunchAgent or grant access.

Coverage includes configuration validation and distinct Microsoft/Zoom addresses; route/identity binding; browser state and PKCE; permission verification; rejected wrong-account callbacks; encrypted storage; single-writer protection; startup/pause/restart behavior; DM creation crash handling; source and destination proofs; duplicate events; reaction add/change/remove; unknown outcomes; Office references and preview fallbacks; native file identity/URL/byte checks; and bounded synthetic image/GIF fixtures.

Synthetic image tests are not recipient-client rendering proof. No photographs, cached production image bytes, original pilot tokens, live messages or queue recovery tools are shipped. The native image decoder is built on the recipient’s Mac and should be included in that recipient’s actual JPEG test.

## Fresh installation check

1. `node bin/bridge.mjs verify` succeeds.
2. Configure your own app IDs/users; `node bin/bridge.mjs check` succeeds without connecting to providers.
3. Install the service. Before activation, local health shows `maintenance: true`; no traffic is relayed.
4. Connect only the intended accounts. A wrong-account sign-in must stop with no replacement of the enrolled identity.
5. Activate and inspect forwarding and optional feature status.

## Client-origin acceptance matrix

Use fresh, harmless fixtures and unique text labels. Send each fixture once. Check the recipient’s actual client and file access; record both source and recipient message IDs when troubleshooting. Do not test by repeatedly sending the same file while a prior outcome is uncertain.

| Test | Run in direct chat and each configured channel | Expected result |
| --- | --- | --- |
| Zoom-primary → Teams-primary text | Yes | Correct sender and exact text; no bridge-added attachment warning |
| Teams-primary → Zoom-primary text | Yes | Correct sender and text |
| Bold, italic, emoji | Both directions | Supported formatting/emoji retained |
| New root and threaded reply | Both directions | Reply attaches to its confirmed counterpart root |
| Add 👍, replace with 😆, remove | Both directions | Matching reaction is added, changed and removed once; allow polling delay |
| OneDrive Word/Excel/PowerPoint | Both directions | Recipient opens the original; Teams reference card or Zoom derived thumbnail plus named original link where available |
| SharePoint Word/Excel/PowerPoint | Both directions | Same behavior; original location and sharing remain unchanged |
| Native Zoom GIF and Teams Giphy | Both directions | Inline GIF where supported; clearly identified reference fallback otherwise |
| Small local text file from Zoom | If local files enabled | Recipient opens the transferred copy from the configured existing Microsoft folder |
| Small JPEG/PNG from Zoom | If local files enabled and decoder built | Recipient sees/opens the image; exact bytes or strict JPEG content proof confirms it |
| Teams attachment picker upload | Both directions applicable | Teams’ resulting Microsoft 365 reference reaches Zoom; Office previews where available. This is not a claim of a new binary copy into Zoom |

## Optional presence/calendar checks

Keep each person’s primary and backup clients signed in for the tested scenario. Enable the relevant permissions and configuration first.

1. Change each primary platform between Available, Away and Do Not Disturb; observe the corresponding backup account.
2. Create a current meeting marked Busy; it should take precedence over Available/idle under calendar priority.
3. Change it to Free; it should cease forcing calendar Busy after the next relevant poll.
4. Remove/end the meeting and verify the primary platform regains control. Keep manual Do Not Disturb respected.

## Restart and pause checks

After successful delivery, restart this package’s service. Existing messages/files/reactions must not be duplicated. Pause and reconnect an account, then resume an unchanged configuration; receipts and activation time must remain preserved. Change a route while stopped; startup must remain paused until explicit activation.

If a test produces an uncertain outcome, stop that test and inspect the actual recipient. Do not clear evidence to turn a failing test green. New-organization live acceptance is the final installation validation; automated fake-provider results cannot prove its tenant policy or client presentation.
