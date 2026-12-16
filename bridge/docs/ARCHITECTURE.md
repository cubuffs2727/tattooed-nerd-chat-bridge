# Package architecture

```mermaid
flowchart LR
  TC[Teams clients] <--> MS[Microsoft Graph]
  ZC[Zoom clients] <--> Z[Zoom APIs]
  MS <--> B[Configured forwarding adapters]
  Z <--> B
  B <--> S[Encrypted credentials and durable receipts]
  A[Local setup browser] --> O[Account enrollment and activation]
  O --> B
  C[User and route configuration] --> O
```

`bin/bridge.mjs` validates configuration and starts a loopback-only setup server. Each deployment loads its own two-role identity mapping, app IDs and file/thumbnail trust configuration. The setup controller owns explicit activation and creates an initial cutover. Restarts with the same approved configuration preserve that cutover; configuration changes require explicit activation.

The runtime reuses the working forwarding, markup, cloud-reference, GIF, file-verification, reaction and presence adapters. Their person-specific identity checks now derive from configuration. The fresh runtime does not import the old prototype server, legacy workers, push/subscription experiments, recovery scripts or private data.

Provider writes require source/route/actor binding and durable intent. Recipient verification records a confirmed result. Duplicate polls and process restarts consult the saved receipt. Uncertain writes remain held; read-only reaction reconciliation can confirm an already-visible result without sending the reaction again.

The data directory has its own AES-256-GCM key, encrypted credentials and ledgers, restrictive file permissions and a single-writer lock. A marker rejects accidental reuse of another application’s private directory. No queue/key/token migration is performed by this release.

Microsoft 365 references are checked under both people’s existing access. Originals and sharing stay in Microsoft 365. Native Zoom file copies use an explicitly selected existing folder and a bounded upload path. Download URLs and redirects remain restricted to exact configured provider hosts and file IDs; opaque signed URLs do not escape into recipient messages. Native JPEG proof requires matching content, orientation, color profile and coding/entropy checks after local decoding.

## Deliberate first-release limits

- Two people, one primary on each platform; at most 20 explicit conversation routes.
- Both users enroll Microsoft and Zoom accounts. Presence uses the tested backup-client setup.
- Polling delivery/reactions; no active subscription/webhook worker in this package.
- Single Mac process and local encrypted state; no cluster/database HA.
- Local setup on the host Mac only; no public admin endpoint.
- Thumbnail/image presentation can vary by provider, regional media host and client version. Reference fallback remains available.
- No automatic queue compaction, ambiguous-file retry, tenant-wide provisioning, cross-tenant identity automation or Marketplace publishing workflow.

Expanding this into a company-wide service would require a separate multi-user identity model, durable service database/queues, tenant isolation, subscription/event workers, retention, monitoring and operational ownership. Those changes are outside this portable two-person pilot package.
