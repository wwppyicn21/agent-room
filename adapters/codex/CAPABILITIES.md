# Codex adapter capabilities (P1, unverified)

The P1 contract requires capability claims to be backed by evidence. This adapter currently has
unit coverage only for its durable delivery-state file; it has **no** integration test against a
real Codex app-server and must not be registered as a native Delivery adapter yet.

| Capability | Declared | Evidence |
| --- | --- | --- |
| `attachExistingSession` | false | Codex thread ids can be persisted, but attaching to a pre-existing native thread is not covered by a test. |
| `createSession` | false | `codex-app-server.js` implements thread creation, but no CI test runs the app-server. |
| `sendMessage` | true | The bridge sends prompt requests; covered by code inspection and unit-level state tests only. |
| `streamEvents` | true | Assistant deltas are consumed by the bridge; no integration test. |
| `readHistory` | false | No tested history read. |
| `interrupt` | true | Task cancellation maps to the app-server interrupt path; no integration test. |
| `resumeSession` | false | Resume exists in code but is unverified. |
| `deliveryModes` | [] | Do not claim `native_push` or `independent_session` until the integration test lands. |

## What still needs proof

- Create a real Codex thread through the app-server and show the Room message in its native history.
- Resume the same thread after a process restart and show the mapping is stable.
- Prove a Room message is not duplicated when a delivery is replayed.
- Run this in CI; until then the adapter's capabilities are documentation, not verified claims.
