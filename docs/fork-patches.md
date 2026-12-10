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
