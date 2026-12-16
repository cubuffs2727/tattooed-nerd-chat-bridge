# Users, routes and file destinations

Use `config.example.json` as a template, or run the configuration wizard. Real settings live outside the release directory. The configuration contains app IDs and account addresses, not passwords or tokens. Keep it private because it identifies your organization and conversation mappings.

## Users

This release supports exactly two people, with one `primary: "zoom"` and one `primary: "teams"`. Each has a stable `key`, a display name, a lowercase `microsoftEmail` and a lowercase `zoomEmail`. Addresses may differ across platforms. Microsoft identity IDs and Zoom user IDs are obtained through verified sign-in rather than copied from another installation.

```json
"users": [
  {"key":"morgan","displayName":"Morgan","primary":"zoom","microsoftEmail":"morgan@company.example","zoomEmail":"morgan@zoom-company.example"},
  {"key":"alex","displayName":"Alex","primary":"teams","microsoftEmail":"alex@company.example","zoomEmail":"alex@zoom-company.example"}
]
```

Only the primary platform is authoritative for that person’s messages and reactions. The corresponding account represents them on the other platform. This prevents mirrored messages/reactions feeding back indefinitely. Other members’ messages in a configured channel are not relayed by this two-person release.

## Direct chat

```json
{"id":"direct","kind":"dm","name":"Morgan and Alex","teams":{"chatId":null},"zoom":{}}
```

`chatId: null` allows one explicit chat creation/lookup during activation. For an existing chat, put its exact ID in `teams.chatId`. Membership is checked against both enrolled Microsoft IDs. Unknown creation outcomes are not retried automatically; enter the actual existing chat ID after investigating.

## Channel pairs

There can be up to 20 routes in total: at most one direct chat and up to 19 channel pairs when that DM is included. Use existing channels and make both users members through each platform’s ordinary administration tools.

```json
{
  "id":"project-alpha",
  "kind":"channel",
  "name":"Project Alpha",
  "teams":{
    "teamId":"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    "channelId":"19:your-channel-id@thread.tacv2"
  },
  "zoom":{"channelId":"your-zoom-channel-id"}
}
```

Each Teams or Zoom channel can belong to only one route in this release. Replies map through confirmed root messages. A reply to an unmapped old root is held; old history is not automatically imported to invent the missing parent.

### Finding channel IDs

After enabling channel routes and connecting accounts with the listed read permissions:

```sh
node bin/bridge.mjs discover --config "/absolute/path/config.json"
```

The command reads the Teams-primary user’s joined teams/channels and the Zoom-primary user’s channels. It outputs IDs and names, not messages or credentials. A `truncated: true` result means pagination or the bounded team limit prevented a complete inventory; obtain the exact remaining IDs through your normal admin/API tools. Discovery does not add access or create channels.

You can also obtain a Teams team/channel ID from its **Copy link to channel** link. The Zoom ID must be the actual API channel ID, not the channel’s display name. If you are configuring channels after initial DM-only consent, add a valid channel entry and reconnect the relevant accounts for the additional scopes before discovery.

## Microsoft 365 originals and previews

The bridge preserves the original OneDrive/SharePoint URL and existing sharing. Both enrolled people must already resolve the same file and drive identity. It does not create public links or add grants. Office previews in Zoom are derived thumbnail images accompanied by the named original link; they are not a claim of a native Zoom Microsoft 365 app card.

`microsoft.thumbnailHosts` is an exact allow-list for Microsoft media thumbnail hosts. The shipped default reflects the tested region. Another tenant may return a different regional `*-mediap.svc.ms` host. An administrator should confirm the returned Microsoft host and add only that exact hostname. An unsupported/unavailable thumbnail falls back to the working named reference; it does not stop the original link from being useful.

The optional Zoom Microsoft 365 Marketplace app can provide its own native file picker. Its installation/account connection is separate from this bridge. Bridging does not install it or change its sharing choices.

## Local-file destination

Enable `features.localFiles` only after configuring an existing folder and installing the native image verifier:

```json
"nativeFiles": {
  "ownerUserKey":"alex",
  "driveId":"existing-microsoft-drive-id",
  "folderId":"existing-folder-item-id"
}
```

The owner must be one of the configured users. For Zoom binary files, the bridge checks the selected folder under both users’ existing Microsoft access before uploading. Files receive unique storage names to avoid overwriting originals. Supported small JPEG/PNG uploads may instead be embedded into Teams. No transfer changes the original Microsoft 365 cloud file’s sharing settings.

Add exact Zoom download hosts in `zoom.downloadHosts`, for example `file.zoom.us` and your organization’s `company.zoom.us`. Wildcards, non-Zoom hosts, credentials in URLs, arbitrary redirects and different file IDs are rejected. Signed file URLs are never published as recipient links.

Native transfers are bounded to 20 MiB per file, with one native attachment per source in this adapter. Inline image handling has tighter size/dimension limits. Multiple unresolved native attachments are held rather than silently discarded.

## Changing settings safely

Pause on the setup page, stop this package’s service, back up its data, edit the configuration, check it, and start it again. A changed configuration stays paused until explicitly activated. App/account/feature changes may require fresh consent. Changed configurations establish a new start time; paused traffic is not silently replayed. An unchanged pause/resume or restart preserves the original start time and existing receipts.

Rerunning the wizard rebuilds the route list from the answers; include all desired channel pairs. It saves a configuration backup before replacing an existing file. Do not edit encrypted receipts or reuse another installation’s storage key.
