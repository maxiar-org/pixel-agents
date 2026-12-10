/**
 * OpenHands push provider (maxiar-org fork patch, see docs/fork-patches.md).
 *
 * OpenHands Agent Canvas runs ACP agents (Claude Code, Codex, Gemini) inside a
 * server: there is no CLI on this machine to install hooks into and no JSONL
 * transcript to watch. An external bridge polls the agent server and POSTs
 * small, already-normalized events to /api/hooks/openhands with the server's
 * Bearer token. Every agent it creates takes the hooks-only path (no
 * transcript), so nothing in the file-watching code is involved.
 *
 * Wire format (one JSON object per POST):
 *   { hook_event_name: 'SessionStart', session_id, cwd }
 *   { hook_event_name: 'ToolStart', session_id, tool_id, tool_kind, title? }
 *   { hook_event_name: 'ToolEnd', session_id, tool_id }
 *   { hook_event_name: 'TurnEnd', session_id, awaiting_input? }
 *   { hook_event_name: 'SessionEnd', session_id, reason? }
 */

import type { AgentEvent, HookProvider } from '../../../../../core/src/provider.js';

/** ACP tool kinds (Agent Client Protocol `ToolKind`). */
const ACP_TOOL_KINDS = [
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'switch_mode',
  'other',
] as const;

const READING_KINDS = new Set(['read', 'search', 'fetch', 'think']);

const STATUS_VERB: Record<string, string> = {
  read: 'Reading',
  edit: 'Editing',
  delete: 'Deleting',
  move: 'Moving',
  search: 'Searching',
  execute: 'Running',
  think: 'Thinking',
  fetch: 'Fetching',
  switch_mode: 'Switching mode',
  other: 'Working',
};

const MAX_TITLE = 60;

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Tool kinds outside the ACP list are reported as `other`. */
function toolKind(value: unknown): string {
  const kind = str(value);
  return kind && (ACP_TOOL_KINDS as readonly string[]).includes(kind) ? kind : 'other';
}

export const openhandsProvider: HookProvider = {
  kind: 'hook',
  id: 'openhands',
  displayName: 'OpenHands',
  protocolVersion: 1,

  normalizeHookEvent(raw) {
    const sessionId = str(raw['session_id']);
    if (!sessionId) return null;
    let event: AgentEvent;
    switch (raw['hook_event_name']) {
      case 'SessionStart': {
        const cwd = str(raw['cwd']);
        if (!cwd) return null; // adoption needs a directory: no cwd, no agent
        event = { kind: 'sessionStart', source: 'openhands', cwd };
        break;
      }
      case 'ToolStart': {
        const toolId = str(raw['tool_id']);
        if (!toolId) return null;
        event = {
          kind: 'toolStart',
          toolId,
          toolName: toolKind(raw['tool_kind']),
          input: { title: str(raw['title']) },
        };
        break;
      }
      case 'ToolEnd': {
        const toolId = str(raw['tool_id']);
        if (!toolId) return null;
        event = { kind: 'toolEnd', toolId };
        break;
      }
      case 'TurnEnd':
        event = { kind: 'turnEnd', awaitingInput: raw['awaiting_input'] === true };
        break;
      case 'SessionEnd':
        event = { kind: 'sessionEnd', reason: str(raw['reason']) };
        break;
      case 'PermissionRequest':
        // The agent waits for a tool approval: the office shows "Needs approval".
        event = { kind: 'permissionRequest' };
        break;
      default:
        return null;
    }
    return { sessionId, event };
  },

  // Nothing is installed on this machine: the bridge runs elsewhere.
  async installHooks() {},
  async uninstallHooks() {},
  async areHooksInstalled() {
    return true;
  },
  consentDisclosure() {
    return {
      headline: 'OpenHands bridge',
      disclosure:
        'Nothing is installed. An external bridge reports OpenHands conversations to this office with the server token.',
    };
  },

  formatToolStatus(toolName, input) {
    const verb = STATUS_VERB[toolName] ?? STATUS_VERB['other'];
    const title =
      input && typeof input === 'object'
        ? str((input as Record<string, unknown>)['title'])
        : undefined;
    if (!title) return verb;
    const firstLine = title.split('\n', 1)[0];
    const short =
      firstLine.length > MAX_TITLE ? `${firstLine.slice(0, MAX_TITLE - 1)}…` : firstLine;
    return `${verb}: ${short}`;
  },
  // No ACP tool should raise the heuristic "needs permission" bubble: the
  // bridge only reports what the agent server confirms.
  permissionExemptTools: new Set<string>(ACP_TOOL_KINDS),
  subagentToolNames: new Set<string>(),
  readingTools: READING_KINDS,
};
