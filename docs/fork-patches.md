# maxiar-org fork: patches over upstream

This fork serves the office of the Dev AI Team Control Center
(`maxiar-org/ai-dev-team`, `docs/architecture/control-center-discovery.md`).
Keep this list current. Every patch must be small, tested and removable.

| Base             | SHA                                                |
| ---------------- | -------------------------------------------------- |
| Upstream release | v1.6.0, `4dd14d612fd37d89ffbbc977959f572395c4eec8` |

## Branches

- `upstream-main`: clean mirror of upstream. Fast-forward only, never our commits.
- `integration`: stable branch consumed by Dev AI Team (pinned by SHA). Changes land only through reviewed PRs.
- `feature/*`: one patch per branch.
- `sync/upstream-<tag>`: temporary merge of a new upstream release into `integration`.

## Patch 1: OpenHands push provider

**Why:** upstream routes every `/api/hooks/:providerId` event through the single Claude provider. The `providerId` argument is ignored (`hookEventHandler.ts`, `handleEvent(_providerId, …)`). OpenHands Agent Canvas runs ACP agents on a server, with no local CLI and no transcript. An external bridge (`dispatcher/oficina.py` in ai-dev-team) reports them.

**Files:**

| File                                               | Change                                                                                                    |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `server/src/providers/hook/openhands/openhands.ts` | New `HookProvider`: normalizes 5 bridge events, installs nothing                                          |
| `server/src/providers/index.ts`                    | `pushProviders` list, kept out of `hookProviders` (no consent ask)                                        |
| `server/src/agentRuntime.ts`                       | One `HookEventHandler` per push provider, routed by provider id; register, unregister and dispose fan out |
| `server/src/cli.ts`                                | The standalone CLI passes `pushProviders` (the VS Code adapter is untouched)                              |
| `server/__tests__/openhandsProvider.test.ts`       | Wire format, routing, adoption gate, fallback                                                             |

**Behavior:**

- Agents take upstream's existing hooks-only path (no transcript).
- They are adopted only with Watch All Sessions on, or under a tracked directory: the same gate as Claude.
- The area is the `cwd` basename (the project).

**Retirement:** offer upstream a generic "push provider" registry. Drop this patch once upstream routes by provider id.

## Patch 2: runtime dependency audit

**Why:** `ws` 8.21.1 (through `@fastify/websocket`) is vulnerable to GHSA-37g9-w4hg-h9qr, a high-severity memory-exhaustion DoS through pongs. The office is served behind Cloudflare Access, but the WebSocket stays reachable.

**Files:** `package-lock.json` only (`npm audit fix --omit=dev`): `ws` 8.23.2, `glob` 13.0.7, `minimatch` 10.2.6.

**Remaining:** 2 moderate advisories in `glob`/`minimatch` through `@fastify/static`. Fixing them needs a semver-major bump. The patterns are the server's own static paths, not user input. Re-check on every sync.

**Retirement:** drop once upstream's lockfile carries `ws` >= 8.22.3.

## Patch 3: agent name from a push provider

**Why:** the office labels an agent by its directory (the repo), which is also the key of its Area. Eduardo wants the dispatcher slot shown too ("El Code", "El Claudio", "La Jeni"). Upstream has no way for a hook to name an agent.

**Files:**

| File                                         | Change                                                                                                                                          |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/src/agentRuntime.ts`                 | After a push provider's event, `agent_name` sets `agentName` (trimmed, max 40) on that session's agent, broadcast as `agentTeamInfo`; persisted |
| `server/__tests__/openhandsProvider.test.ts` | Named once adopted, only on change, directory untouched; ignored for Claude hooks and team members                                              |

**Behavior:**

- The name rides on upstream's `agentName`, the overlay's role line above the activity (used for Teammates). No webview change.
- It is replayed to connecting clients by `resendAgentActivity`.
- Agents in a team are never renamed, so team routing (which always also needs `teamName` or `leadAgentId`) is unaffected.

**Retirement:** fold into the push provider registry proposal (patch 1).

## Patch 4: replay a hooks-only agent's last tool

**Why:** a client that connects mid-turn showed a working OpenHands agent as "Idle". `resendAgentActivity` replays `activeToolStatuses`, but a hooks-only agent never fills it: hooks only broadcast the tool, and the transcript that fills the maps does not exist. The bridge also reports each tool after it finished, so between two tools there is nothing active to replay.

**Files:**

| File                                           | Change                                                                                                           |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `server/src/types.ts`                          | `lastHookToolId`, `lastHookToolStatus`, `lastHookToolName` on `AgentState`                                       |
| `server/src/hookEventHandler.ts`               | PreToolUse stores them for hooks-only agents; turn end (`markAgentWaiting`) clears them                          |
| `server/src/agentActivityResend.ts`            | Step 3b: mid-turn, a hooks-only agent with no tool maps replays its last tool (done, unless it is still running) |
| `server/__tests__/agentActivityResend.test.ts` | Replay between tools, a running tool left open, nothing after the turn                                           |
| `server/__tests__/openhandsProvider.test.ts`   | End to end: OpenHands ToolStart/ToolEnd, then a late client sees the tool; after TurnEnd it does not             |

**Behavior:**

- The office keeps a done tool's text while the agent is active, so the late client shows the same line as a client that was there all along.
- Claude agents with a transcript are unchanged: their maps are filled, and the replay only runs when they are empty.

**Retirement:** offer upstream together with patch 1; hooks-only agents from any provider hit the same gap.

## Patch 5: answer a waiting agent from the office

**Why:** in ai-dev-team, an agent that hits a question stops with `needs:human` and its character waits. Eduardo wants to read the question and answer it from the office instead of going to GitHub. The office only relays: the bridge owns the work item and the credential, and GitHub stays the source of truth.

**Files:**

| File                                                                                         | Change                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/src/actionsRoutes.ts`                                                                | `GET /api/actions/question/:agentId` and `POST /api/actions/answer/:agentId` relay to `PIXEL_ACTIONS_URL` with `PIXEL_ACTIONS_TOKEN`; only for push-provider agents; the POST requires a same-origin `Origin` |
| `server/src/httpServer.ts`, `server/src/server.ts`                                           | Register the routes in standalone mode when both variables are set                                                                                                                                            |
| `server/src/agentRuntime.ts`                                                                 | Tag hooks-only agents with the push provider that feeds them (`providerId`)                                                                                                                                   |
| `server/src/hookEventHandler.ts`, `server/src/types.ts`, `server/src/agentActivityResend.ts` | Store `awaitingInput` at turn end and replay it to late clients                                                                                                                                               |
| `webview-ui/src/office/engine/officeState.ts`                                                | "Waiting for input" no longer expires after 2 s (it clears when the agent works again), and reaches a character created after the status arrived                                                              |
| `webview-ui/src/office/answer/*`, `ToolOverlay.tsx`                                          | A selected waiting agent shows the question, a link to it, a text box and **Answer**                                                                                                                          |
| Tests                                                                                        | `actionsRoutes.test.ts`, `openhandsProvider.test.ts`, `answerApi.test.ts`, `waitingForInput.test.ts`                                                                                                          |

**Security:** the routes add no authentication of their own: they rely on the reverse proxy in front of the office (Cloudflare Access, "only Eduardo"). The POST requires `Origin` equal to `Host` (CSRF). The office never holds the credential the answer is written with; the bridge does, on an internal network.

**Retirement:** the two webview fixes ("Waiting for input" sticky, late clients) and the `awaitingInput` replay are upstream bugs: offer them on their own. The relay is specific to an external bridge: offer it with the push provider registry (patch 1).

## Patch 6: tool approval from a push provider

**Why:** ai-dev-team also brings Eduardo's own Claude Code sessions (on his Mac) into the office, through the same push provider (CC-012, `oficina_colector.py`). When one of them stops for a tool approval, the office should say so, as it does for local Claude sessions. The push provider had no event for it.

**Files:**

| File                                               | Change                                                                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `server/src/providers/hook/openhands/openhands.ts` | `PermissionRequest` normalizes to upstream's `permissionRequest` ("Needs approval", sound, bubble) |
| `server/src/agentActivityResend.ts`                | Step 3b (patch 4) carries `permissionActive`, so a late client keeps "Needs approval"              |
| `server/__tests__/openhandsProvider.test.ts`       | Normalization; live and late client; the next tool clears it                                       |

**Behavior:** the same path as Claude's own `PermissionRequest` hook: the next `ToolStart` or the turn end clears it.

**Retirement:** fold into the push provider registry proposal (patch 1); the step 3b line goes with patch 4.

## Patch 7: idle characters wander inside their area

**Why:** with areas per repo and a shared, unzoned room, an idle character (for example a session waiting for its human) left its seat and wandered across the whole office, so it showed up in other repos' rooms. It should stay in its own room.

**Files:**

| File                                          | Change                                                                                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `webview-ui/src/office/engine/officeState.ts` | `wanderTiles(ch)`: the walkable tiles of the seat's area, or the unzoned ones for an unzoned seat, cached per layout; passed to `updateCharacter` |
| `webview-ui/test/wanderInArea.test.ts`        | Area seat, unzoned seat, no areas (upstream behavior) and a long idle run that never leaves the area                                              |

**Behavior:** only the wander destination changes; the walk back to the seat is upstream's. Without areas, without a seat, or when the area has no free floor, a character may go anywhere, as upstream.

**Retirement:** propose upstream as an option of the Areas feature.
