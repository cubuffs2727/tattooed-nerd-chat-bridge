# Operating the private pilot

## Locations and service

Default application home:

`~/Library/Application Support/Tattooed Nerd Chat Bridge/`

| Location | Contents |
| --- | --- |
| `config.json` | Your users, app IDs, feature settings and route mappings |
| `releases/0.1.0/` | Verified application, tests and documentation |
| `data/` | Private key, encrypted credentials and durable receipts |
| `Microsoft-Bridge-Public.cer` | Public certificate for the Entra app |
| `logs/service.log` | Startup/status log |
| `logs/service-error.log` | Startup/operational errors |

LaunchAgent: `~/Library/LaunchAgents/com.tattooednerd.chatbridge.plist`. The job uses the Node binary selected during installation. Updating/removing that Node installation may require updating the job’s path. It restarts on crashes and at login; the Mac must be awake with this user logged in.

The setup listener binds only `127.0.0.1`, using port 4487 by default. It rejects nonlocal peers, unexpected Host headers and cross-origin control forms. Do not expose it publicly or port-forward it. There is no LAN administration mode in this package.

## Health and pause/resume

Open the local setup page and its **View local health** link. Confirm forwarding is running, `error` is null and `listErrors` is empty. Presence/reaction feature status is shown separately. A listening server alone does not prove message delivery; perform a fresh recipient check.

Use **Pause forwarding** before reconnecting accounts or changing an app secret. Pausing stops new timer cycles and waits for current work to finish. If it cannot confirm completion, preserve state and inspect the error. It does not cancel a provider request and pretend the request never happened.

**Activate / resume** with an unchanged configuration preserves the original activation time and receipts. A normal service restart also preserves an already approved activation, including the ability to renew existing credentials with the same scopes. A changed configuration will not automatically start; explicit activation establishes a new start time after checks pass.

## Stop and start this package’s service

These commands address only this package’s job:

```sh
launchctl bootout "gui/$UID/com.tattooednerd.chatbridge"
```

```sh
launchctl bootstrap "gui/$UID" "$HOME/Library/LaunchAgents/com.tattooednerd.chatbridge.plist"
```

Use the setup page’s Pause button first when the intent is to remain paused. A shutdown/restart by itself preserves the existing activation state. Never start a foreground copy and the background service against the same data directory; the installation lock rejects a second writer.

## Account reconnection and expiry

Normal operation renews existing credentials without adding scopes. A rotated token is quarantined locally, encrypted, before replacement identity/scopes are verified. Missing/changed identity, unexpected scopes or an unknown refresh outcome stops further automatic attempts for review.

To reconnect: pause, use the configured person’s sign-in links, verify the provider account, complete consent, then resume. Do not paste tokens into a support message or copy another installation’s credentials. Reauthorization must preserve an existing immutable identity unless an operator deliberately configures a different deployment.

The generated Microsoft certificate lasts one year. Replace it through an organized overlap/rotation procedure before expiry. The `certificate` command preserves an existing certificate and will not silently replace the key registered in Entra. Certificate rotation is an operator task in this release.

## Backup and restore

1. Pause and stop this service. Confirm it is stopped before copying state.
2. Back up the complete application home and LaunchAgent to protected encrypted storage. Include `storage.key`; without it the encrypted credentials/receipts cannot be restored. Anyone with both the key and encrypted state can decrypt that installation, so protect the backup as credentials.
3. Verify backup file hashes/readback and ownership before relying on it.
4. Restore with private directory mode 700 and private files mode 600. Start one writer only, inspect health, then verify a fresh fixture at the recipient.

A fresh installation uses a new key and new accounts. A restore of the same installation needs the original key and complete state. Do not mix the two.

## Unknown delivery or media outcomes

The bridge records an intent before a provider write. If the response or recipient verification is uncertain, it keeps the affected operation held instead of automatically sending it again. A known matching reaction can be confirmed through exact readback without reissuing it.

Do not delete a held entry, reset a ledger or resend a file merely because a timeout occurred. First determine whether the recipient already received it. This release does not expose a bulk retry/reset button. An operator/developer should review uncertain file/message outcomes using the exact source and destination IDs, with a protected backup before any repair.

## Configuration changes and upgrades

Pause, stop, verify a backup, then edit/check configuration. Reconnect users if the app IDs, accounts or required permissions changed. Changed configurations start from a new activation time; do not assume messages sent while paused will replay.

The first-release installer refuses to overwrite an existing LaunchAgent or a different release under the same version. For an upgrade, retain the old release, install a separately verified new version, update only this job’s program path while stopped, then start and verify. Keep current private state and receipts during source rollback. Restoring an older queue snapshot over newly delivered messages can cause duplicates.

## Remove the service

Pause, stop the job with the command above, and move its exact LaunchAgent file into the application home as an archived/disabled copy. Credentials/data are intentionally retained for recovery. Revoke app access in your provider accounts when retiring the pilot. Remove its private data separately only after deciding no recovery or audit is needed.

## Capacity and support limits

The forwarding ledger is bounded to 5,000 entries; several media ledgers are bounded to 100 entries. Capacity is held for review rather than automatically deleting evidence. This pilot does not include a production retention/compaction service, multi-host coordination, an HA database, or automatic failover routing. Contact the project maintainer for capacity management instead of resetting state.
