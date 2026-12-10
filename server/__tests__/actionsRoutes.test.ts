import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import { actionsFromEnv, isSameOriginPost, registerActionRoutes } from '../src/actionsRoutes.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import type { AgentState } from '../src/types.js';

function agent(id: number, providerId: string, sessionId: string): AgentState {
  return { id, providerId, sessionId } as AgentState;
}

function setup(bridge: { status: number; body: unknown } = { status: 200, body: { key: 'x#1' } }) {
  const store = new AgentStateStore();
  store.set(1, agent(1, 'openhands', 'conv-1'));
  store.set(2, agent(2, 'claude', 'claude-session'));
  const fetchImpl = vi.fn(
    async () =>
      new Response(JSON.stringify(bridge.body), {
        status: bridge.status,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
  const app = Fastify();
  registerActionRoutes(app, { url: 'http://bridge:8092', token: 'secret', store, fetchImpl });
  return { app, fetchImpl };
}

const sameOrigin = { origin: 'https://oficina.example', host: 'oficina.example' };

describe('answer from the office (fork patch 5)', () => {
  it('is configured only with both variables', () => {
    expect(actionsFromEnv({})).toBeUndefined();
    expect(actionsFromEnv({ PIXEL_ACTIONS_URL: 'http://b:8092/' })).toBeUndefined();
    expect(
      actionsFromEnv({ PIXEL_ACTIONS_URL: 'http://b:8092/', PIXEL_ACTIONS_TOKEN: 't' }),
    ).toEqual({ url: 'http://b:8092', token: 't' });
  });

  it('requires a same-origin POST', () => {
    expect(isSameOriginPost('https://oficina.example', 'oficina.example')).toBe(true);
    expect(isSameOriginPost(undefined, 'oficina.example')).toBe(false);
    expect(isSameOriginPost('https://evil.example', 'oficina.example')).toBe(false);
    expect(isSameOriginPost('not a url', 'oficina.example')).toBe(false);
  });

  it('relays the question of a push-provider agent with the bridge token', async () => {
    const { app, fetchImpl } = setup();
    const res = await app.inject({ method: 'GET', url: '/api/actions/question/1' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ key: 'x#1' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://bridge:8092/pregunta?session=conv-1');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret');
  });

  it('never relays for Claude agents or unknown ids', async () => {
    const { app, fetchImpl } = setup();
    expect((await app.inject({ method: 'GET', url: '/api/actions/question/2' })).statusCode).toBe(
      404,
    );
    expect((await app.inject({ method: 'GET', url: '/api/actions/question/9' })).statusCode).toBe(
      404,
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('relays an answer with the session, trimmed', async () => {
    const { app, fetchImpl } = setup({ status: 200, body: { url: 'https://github.com/x' } });
    const res = await app.inject({
      method: 'POST',
      url: '/api/actions/answer/1',
      headers: sameOrigin,
      payload: { text: '  es solo una prueba  ' },
    });
    expect(res.statusCode).toBe(200);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://bridge:8092/responder');
    expect(JSON.parse(init.body as string)).toEqual({
      session: 'conv-1',
      text: 'es solo una prueba',
    });
  });

  it('refuses cross-site, empty or too long answers before reaching the bridge', async () => {
    const { app, fetchImpl } = setup();
    const post = (headers: Record<string, string>, text: string) =>
      app.inject({ method: 'POST', url: '/api/actions/answer/1', headers, payload: { text } });
    expect((await post({ host: 'oficina.example' }, 'hola')).statusCode).toBe(403);
    expect((await post({ ...sameOrigin, origin: 'https://evil.example' }, 'hola')).statusCode).toBe(
      403,
    );
    expect((await post(sameOrigin, '   ')).statusCode).toBe(400);
    expect((await post(sameOrigin, 'x'.repeat(4001))).statusCode).toBe(400);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('passes the bridge verdict through, but its 401 is a server problem', async () => {
    let { app } = setup({ status: 409, body: { error: 'ya respondida' } });
    let res = await app.inject({
      method: 'POST',
      url: '/api/actions/answer/1',
      headers: sameOrigin,
      payload: { text: 'hola' },
    });
    expect(res.statusCode).toBe(409);
    ({ app } = setup({ status: 401, body: {} }));
    res = await app.inject({ method: 'GET', url: '/api/actions/question/1' });
    expect(res.statusCode).toBe(502);
  });
});
