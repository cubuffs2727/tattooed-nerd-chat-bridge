# App permissions and account boundaries

Create your own applications and enroll only the intended two users. This release uses delegated Microsoft and user-managed Zoom access. It does not request Microsoft application permissions, Zoom `:admin` scopes, shared-access permissions, or automatically create sharing grants.

The bridge’s exact route filters are application controls. A delegated provider permission can cover more data than a single configured conversation. For example, `Files.Read.All` covers files the signed-in user can access, and `ChannelMessage.Read.All` covers channel messages available under that delegated grant. The package does not turn those permissions into provider-side per-channel restrictions.

## Microsoft Graph

Both configured Microsoft users sign in. Add the following **delegated** scopes to your Entra app. The local `/permissions` page shows the exact request for your configuration.

| Permission | When needed | Purpose |
| --- | --- | --- |
| `User.Read` | Always | Verify the signed-in profile |
| `Chat.ReadWrite` | Always | Read/send the mapped DM and synchronize its reactions |
| `Chat.Create` | Always requested | Explicitly create/obtain the configured two-person DM when its ID is null |
| `Files.Read.All` | Always | Verify Microsoft 365 reference identity and existing recipient access |
| `Files.ReadWrite` | Local-file feature | Upload native Zoom file copies into the selected existing Microsoft folder |
| `Team.ReadBasic.All` | Channels | Discover joined teams |
| `Channel.ReadBasic.All` | Channels | Discover channel IDs |
| `ChannelMessage.Read.All` | Channels | Read the configured channel posts/replies |
| `ChannelMessage.Send` | Channels | Send channel posts/replies and set/unset reactions |
| `Presence.Read` | Presence | Read the primary Teams presence |
| `Presence.ReadWrite` | Presence | Represent a user’s presence through that user’s enrolled account |
| `Calendars.ReadBasic` | Calendar priority | Inspect current event times, Free/Busy and cancellation/response fields |

The OAuth request also includes `openid profile email offline_access`. Passwords are entered on Microsoft’s page, never in the configuration. A certificate-signed short-lived assertion authenticates the bridge app during code exchange/refresh.

Some permissions and organizational consent policies require administrator involvement. Use the organization’s approved consent/assignment process. Restrict who can use the app to the pilot users when appropriate. This package does not automate an organization-wide grant, role elevation or Graph Explorer access.

References: [Microsoft authorization code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow), [certificate credentials](https://learn.microsoft.com/en-us/entra/identity-platform/certificate-credentials), [chat creation](https://learn.microsoft.com/en-us/graph/api/chat-post?view=graph-rest-1.0), [chat membership reads](https://learn.microsoft.com/en-us/graph/api/chat-list-members?view=graph-rest-1.0), [reaction permissions](https://learn.microsoft.com/en-us/graph/api/chatmessage-setreaction?view=graph-rest-1.0).

## Zoom

Configure these non-admin scopes in the user-managed app. Each user’s authorization request includes only the scopes needed by that role and the enabled features.

| Scope | Requested for | Purpose |
| --- | --- | --- |
| `user:read:user` | Both users | Verify the signed-in identity |
| `team_chat:write:user_message` | Both users | Publish bridged message text |
| `team_chat:read:list_user_messages` | Both users | Read message history for the configured routes |
| `team_chat:read:user_message` | Both users | Read exact source/recipient messages |
| `team_chat:read:list_user_channels` | Both users when channels configured | Discover existing channel IDs |
| `team_chat:update:message_emoji` | Teams-primary user when reactions enabled | Mirror that person’s Teams reactions onto Zoom |
| `team_chat:write:message_files` | Teams-primary user when GIFs or Office previews enabled | Publish a GIF or a derived thumbnail into the mapped conversation |
| `imchat:userapp` | Teams-primary user when GIFs or Office previews enabled | Enable the user-managed Team Chat app capability used by this media path |
| `user:read:presence_status` | Both users when presence enabled | Observe relevant Zoom presence |
| `user:update:presence_status` | Both users when presence enabled | Update the corresponding presence, including optional calendar priority |

The native Zoom-download adapter uses source-bound attachment metadata exposed by the message APIs and validates the exact signed download URL. It does not automatically request additional file-read/admin permissions or use a broad file-search endpoint. An inaccessible attachment is held rather than worked around with wider access.

References: [Zoom Chat API](https://developers.zoom.us/docs/api/chat/), [OAuth app creation](https://developers.zoom.us/docs/integrations/create/), [OAuth flow](https://developers.zoom.us/docs/integrations/oauth/).

## Permissions for Microsoft 365 files

Both people must already have access to the original. Their native Zoom Microsoft 365 picker may offer sharing choices such as channel members or anyone with a link, and viewer/editor. Those choices belong to the native app/user workflow. The bridge preserves the resulting reference and does not change sharing to make its test pass.

For local binary copies, choose an existing destination folder accessible to both people. The bridge checks existing access through both identities and writes through the configured owner. It does not call sharing, invitation or link-creation APIs.
