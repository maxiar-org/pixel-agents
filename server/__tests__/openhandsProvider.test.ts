import * as crypto from 'crypto';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { resendAgentActivity } from '../src/agentActivityResend.js';
import { AgentRuntime } from '../src/agentRuntime.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import { openhandsProvider } from '../src/providers/hook/openhands/openhands.js';
import { hookProviders, pushProviders } from '../src/providers/index.js';

/**
 * [fork patch] OpenHands push provider: an external bridge POSTs normalized
 * events for OpenHands Agent Canvas conversations. These tests pin the wire
 * format and the runtime routing by provider id (upstream routes every hook
 * event through the single Claude provider).
 */
describe('openhandsProvider.normalizeHookEvent', () => {
  const norm = (raw: Record<string, unknown>) => openhandsProvider.normalizeHookEvent(raw);

  it('maps the five bridge events', () => {
    expect(
      norm({ hook_event_name: 'SessionStart', session_id: 's', cwd: '/projects/app' }),
    ).toEqual({
      sessionId: 's',
      event: { kind: 'sessionStart', source: 'openhands', cwd: '/projects/app' },
    });
    expect(
      norm({
        hook_event_name: 'ToolStart',
        session_id: 's',
        tool_id: 't1',
        tool_kind: 'read',
        title: 'cat a',
      }),
    ).toEqual({
      sessionId: 's',
      event: { kind: 'toolStart', toolId: 't1', toolName: 'read', input: { title: 'cat a' } },
    });
    expect(norm({ hook_event_name: 'ToolEnd', session_id: 's', tool_id: 't1' })?.event).toEqual({
      kind: 'toolEnd',
      toolId: 't1',
    });
    expect(
      norm({ hook_event_name: 'TurnEnd', session_id: 's', awaiting_input: true })?.event,
    ).toEqual({
      kind: 'turnEnd',
      awaitingInput: true,
    });
    expect(norm({ hook_event_name: 'SessionEnd', session_id: 's' })?.event.kind).toBe('sessionEnd');
    expect(norm({ hook_event_name: 'PermissionRequest', session_id: 's' })?.event).toEqual({
      kind: 'permissionRequest',
    });
  });

  it('drops malformed events instead of guessing', () => {
    expect(norm({ hook_event_name: 'SessionStart', session_id: 's' })).toBeNull(); // no cwd
    expect(norm({ hook_event_name: 'ToolStart', session_id: 's' })).toBeNull(); // no tool id
    expect(norm({ hook_event_name: 'ToolStart', tool_id: 't' })).toBeNull(); // no session
    expect(norm({ hook_event_name: 'PreToolUse', session_id: 's' })).toBeNull(); // Claude's, not ours
  });

  it('reports unknown tool kinds as other', () => {
    const out = norm({
      hook_event_name: 'ToolStart',
      session_id: 's',
      tool_id: 't',
      tool_kind: 'rm -rf',
    });
    expect(out?.event).toMatchObject({ toolName: 'other' });
  });

  it('formats the status from the first line of the title', () => {
    expect(openhandsProvider.formatToolStatus('execute', { title: 'npm test\nmore' })).toBe(
      'Running: npm test',
    );
    expect(openhandsProvider.formatToolStatus('edit', {})).toBe('Editing');
    expect(openhandsProvider.formatToolStatus('execute', { title: 'x'.repeat(100) })).toHaveLength(
      69,
    );
  });

  it('is a push provider and stays out of the consent list', () => {
    expect(pushProviders).toContain(openhandsProvider);
    expect(hookProviders).not.toContain(openhandsProvider);
  });
});

describe('AgentRuntime routing for push providers', () => {
  let runtime: AgentRuntime;
  let store: AgentStateStore;

  afterEach(() => runtime?.dispose());

  function dir(): string {
    return path.join(os.tmpdir(), `pxl-openhands-${crypto.randomUUID()}`, 'qr-generator');
  }

  function start(sessionId: string, cwd: string): void {
    runtime.handleHookEvent('openhands', {
      hook_event_name: 'SessionStart',
      session_id: sessionId,
      cwd,
    });
    runtime.handleHookEvent('openhands', {
      hook_event_name: 'ToolStart',
      session_id: sessionId,
      tool_id: 'exec-1',
      tool_kind: 'execute',
      title: 'gh pr view 39',
    });
  }

  it('adopts an OpenHands conversation as a hooks-only agent named after its directory', () => {
    store = new AgentStateStore();
    runtime = new AgentRuntime(store, claudeProvider, pushProviders);
    runtime.watchAllSessions.current = true;
    const messages: Record<string, unknown>[] = [];
    store.on('broadcast', (m) => messages.push(m as Record<string, unknown>));
    start('conv-1', dir());
    expect(store.size).toBe(1);
    const agent = [...store.values()][0];
    expect(agent.hooksOnly).toBe(true);
    expect(agent.isExternal).toBe(true);
    expect(agent.directoryName).toBe('qr-generator');
    // Upstream mints its own hook tool id and sends the status straight to the office.
    expect(messages).toContainEqual(
      expect.objectContaining({
        type: 'agentToolStart',
        status: 'Running: gh pr view 39',
        toolName: 'execute',
      }),
    );
    expect(agent.isWaiting).toBe(false);
  });

  it('clears the tool on ToolEnd and removes the agent on SessionEnd', () => {
    store = new AgentStateStore();
    runtime = new AgentRuntime(store, claudeProvider, pushProviders);
    runtime.watchAllSessions.current = true;
    start('conv-2', dir());
    runtime.handleHookEvent('openhands', {
      hook_event_name: 'ToolEnd',
      session_id: 'conv-2',
      tool_id: 'exec-1',
    });
    const agent = [...store.values()][0];
    expect(agent.currentHookToolId).toBeUndefined();
    runtime.handleHookEvent('openhands', { hook_event_name: 'SessionEnd', session_id: 'conv-2' });
    expect(store.size).toBe(0);
  });

  it('follows the same foreign-session gate as Claude (watch all off, untracked dir)', () => {
    store = new AgentStateStore();
    runtime = new AgentRuntime(store, claudeProvider, pushProviders);
    start('conv-3', dir());
    expect(store.size).toBe(0);
  });

  it('names the agent from agent_name once it is adopted, and only on change', () => {
    store = new AgentStateStore();
    runtime = new AgentRuntime(store, claudeProvider, pushProviders);
    runtime.watchAllSessions.current = true;
    const names: Record<string, unknown>[] = [];
    store.on('broadcast', (m) => {
      if ((m as Record<string, unknown>).type === 'agentTeamInfo')
        names.push(m as Record<string, unknown>);
    });
    const cwd = dir();
    // Before adoption (SessionStart alone is only pending) there is no agent to name.
    runtime.handleHookEvent('openhands', {
      hook_event_name: 'SessionStart',
      session_id: 'conv-5',
      cwd,
      agent_name: 'El Code',
    });
    expect(names).toEqual([]);
    for (const toolId of ['exec-1', 'exec-2']) {
      runtime.handleHookEvent('openhands', {
        hook_event_name: 'ToolStart',
        session_id: 'conv-5',
        tool_id: toolId,
        tool_kind: 'execute',
        title: 'flutter test',
        agent_name: '  El Code  ',
      });
    }
    const agent = [...store.values()][0];
    expect(agent.agentName).toBe('El Code');
    expect(agent.directoryName).toBe('qr-generator'); // the area key is untouched
    expect(names).toEqual([{ type: 'agentTeamInfo', id: agent.id, agentName: 'El Code' }]);
  });

  it('ignores agent_name from Claude hooks and for team members', () => {
    store = new AgentStateStore();
    runtime = new AgentRuntime(store, claudeProvider, pushProviders);
    runtime.watchAllSessions.current = true;
    start('conv-6', dir());
    const agent = [...store.values()][0];
    agent.leadAgentId = 99;
    runtime.handleHookEvent('openhands', {
      hook_event_name: 'ToolEnd',
      session_id: 'conv-6',
      tool_id: 'exec-1',
      agent_name: 'La Jeni',
    });
    expect(agent.agentName).toBeUndefined();
    agent.leadAgentId = undefined;
    runtime.handleHookEvent('claude', {
      hook_event_name: 'Stop',
      session_id: 'conv-6',
      agent_name: 'La Jeni',
    });
    expect(agent.agentName).toBeUndefined();
  });

  it('a client that connects mid-turn sees the last tool, not "Idle"', () => {
    store = new AgentStateStore();
    runtime = new AgentRuntime(store, claudeProvider, pushProviders);
    runtime.watchAllSessions.current = true;
    const cwd = dir();
    runtime.handleHookEvent('openhands', {
      hook_event_name: 'SessionStart',
      session_id: 'conv-7',
      cwd,
    });
    runtime.handleHookEvent('openhands', {
      hook_event_name: 'ToolStart',
      session_id: 'conv-7',
      tool_id: 'exec-1',
      tool_kind: 'execute',
      title: 'flutter test',
    });
    runtime.handleHookEvent('openhands', {
      hook_event_name: 'ToolEnd',
      session_id: 'conv-7',
      tool_id: 'exec-1',
    });

    const late: Record<string, unknown>[] = [];
    resendAgentActivity((m) => late.push(m), store);
    const start = late.find((m) => m.type === 'agentToolStart');
    expect(start?.status).toContain('flutter test');
    expect(late.map((m) => m.type)).toEqual(['agentToolStart', 'agentToolDone', 'agentStatus']);

    runtime.handleHookEvent('openhands', { hook_event_name: 'TurnEnd', session_id: 'conv-7' });
    const afterTurn: Record<string, unknown>[] = [];
    resendAgentActivity((m) => afterTurn.push(m), store);
    expect(afterTurn.some((m) => m.type === 'agentToolStart')).toBe(false);
  });

  it('a tool waiting for approval shows "Needs approval", also to a late client', () => {
    store = new AgentStateStore();
    runtime = new AgentRuntime(store, claudeProvider, pushProviders);
    runtime.watchAllSessions.current = true;
    start('mac-1', dir());
    runtime.handleHookEvent('openhands', {
      hook_event_name: 'ToolStart',
      session_id: 'mac-1',
      tool_id: 'toolu_1',
      tool_kind: 'execute',
      title: 'rm -rf build',
    });
    const agent = [...store.values()][0];
    runtime.handleHookEvent('openhands', {
      hook_event_name: 'PermissionRequest',
      session_id: 'mac-1',
    });
    expect(agent.permissionSent).toBe(true);

    const late: Record<string, unknown>[] = [];
    resendAgentActivity((m) => late.push(m), store);
    expect(late.find((m) => m.type === 'agentToolStart')).toMatchObject({
      status: expect.stringContaining('rm -rf build'),
      permissionActive: true,
    });

    runtime.handleHookEvent('openhands', {
      hook_event_name: 'ToolEnd',
      session_id: 'mac-1',
      tool_id: 'toolu_1',
    });
    runtime.handleHookEvent('openhands', {
      hook_event_name: 'ToolStart',
      session_id: 'mac-1',
      tool_id: 'toolu_2',
      tool_kind: 'read',
      title: 'a.ts',
    });
    expect(agent.permissionSent).toBe(false);
  });

  it('a client that connects after the agent asked sees "Waiting for input"', () => {
    store = new AgentStateStore();
    runtime = new AgentRuntime(store, claudeProvider, pushProviders);
    runtime.watchAllSessions.current = true;
    start('conv-9', dir());
    runtime.handleHookEvent('openhands', {
      hook_event_name: 'TurnEnd',
      session_id: 'conv-9',
      awaiting_input: true,
    });
    const late: Record<string, unknown>[] = [];
    resendAgentActivity((m) => late.push(m), store);
    expect(late.find((m) => m.type === 'agentStatus')).toMatchObject({
      status: 'waiting',
      awaitingInput: true,
    });

    runtime.handleHookEvent('openhands', { hook_event_name: 'TurnEnd', session_id: 'conv-9' });
    const done: Record<string, unknown>[] = [];
    resendAgentActivity((m) => done.push(m), store);
    expect(done.find((m) => m.type === 'agentStatus')?.awaitingInput).toBeUndefined();
  });

  it('marks the agents a push provider feeds, and only those', () => {
    store = new AgentStateStore();
    runtime = new AgentRuntime(store, claudeProvider, pushProviders);
    runtime.watchAllSessions.current = true;
    start('conv-8', dir());
    runtime.handleHookEvent('openhands', { hook_event_name: 'TurnEnd', session_id: 'conv-8' });
    const agent = [...store.values()][0];
    expect(agent.providerId).toBe('openhands');
    agent.providerId = undefined;
    runtime.handleHookEvent('claude', { hook_event_name: 'Stop', session_id: 'conv-8' });
    expect(agent.providerId).toBeUndefined();
  });

  it('without push providers, openhands events fall back to Claude and adopt nothing', () => {
    store = new AgentStateStore();
    runtime = new AgentRuntime(store, claudeProvider);
    runtime.watchAllSessions.current = true;
    start('conv-4', dir());
    expect(store.size).toBe(0);
  });
});
