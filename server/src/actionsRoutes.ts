/**
 * [fork patch 5] Answer a waiting agent from the office.
 *
 * A push-provider agent (OpenHands, fed by an external bridge) that stopped to
 * ask its human something shows "Waiting for input". These routes let the
 * office read that question and send the answer. They only RELAY to the
 * bridge, which owns the session -> work item mapping and the credentials for
 * wherever the answer goes (a GitHub comment, for ai-dev-team). The office
 * server holds no such credential.
 *
 * Enabled only in standalone mode with PIXEL_ACTIONS_URL and
 * PIXEL_ACTIONS_TOKEN set. Authentication is the reverse proxy in front of the
 * office (Cloudflare Access in ai-dev-team), as for any page; the POST also
 * requires a same-origin `Origin` so another site cannot submit for the user.
 *
 *   GET  /api/actions/question/:agentId -> bridge GET  /pregunta?session=<sessionId>
 *   POST /api/actions/answer/:agentId   -> bridge POST /responder {session, text}
 */
import type { FastifyInstance, FastifyReply } from 'fastify';

import type { AgentStateStore } from './agentStateStore.js';
import { pushProviders } from './providers/index.js';

export const ACTIONS_API_PREFIX = '/api/actions';
/** The answer text, as the bridge also caps it. */
export const MAX_ANSWER_LENGTH = 4000;
const BRIDGE_TIMEOUT_MS = 15_000;

export interface ActionsConfig {
  /** Bridge base URL, e.g. http://bridge-oficina:8092 */
  url: string;
  /** Shared secret the bridge expects as a Bearer token */
  token: string;
}

export interface ActionsRouteOptions extends ActionsConfig {
  store: AgentStateStore;
  fetchImpl?: typeof fetch;
}

/** Both variables, or the feature is off. */
export function actionsFromEnv(env: NodeJS.ProcessEnv): ActionsConfig | undefined {
  const url = env.PIXEL_ACTIONS_URL?.trim();
  const token = env.PIXEL_ACTIONS_TOKEN?.trim();
  return url && token ? { url: url.replace(/\/+$/, ''), token } : undefined;
}

/** A browser POST from this very host: Origin is required and must match Host. */
export function isSameOriginPost(origin: string | undefined, host: string | undefined): boolean {
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function registerActionRoutes(app: FastifyInstance, options: ActionsRouteOptions): void {
  const doFetch = options.fetchImpl ?? fetch;
  const pushIds = new Set(pushProviders.map((p) => p.id));

  /** The session of an agent the bridge fed, or undefined. */
  function sessionOf(agentId: string): string | undefined {
    const agent = options.store.get(Number(agentId));
    if (!agent || !agent.providerId || !pushIds.has(agent.providerId)) return undefined;
    return agent.sessionId;
  }

  async function relay(reply: FastifyReply, path: string, init: RequestInit = {}): Promise<void> {
    try {
      const res = await doFetch(`${options.url}${path}`, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string> | undefined),
          Authorization: `Bearer ${options.token}`,
        },
        signal: AbortSignal.timeout(BRIDGE_TIMEOUT_MS),
      });
      const body = (await res.json().catch(() => ({}))) as unknown;
      // The bridge's 401 means OUR token is wrong: a server problem, not the user's.
      reply.code(res.status === 401 ? 502 : res.status).send(body);
    } catch {
      reply.code(502).send({ error: 'The bridge did not answer' });
    }
  }

  const params = {
    type: 'object',
    properties: { agentId: { type: 'string', pattern: '^[0-9]+$' } },
    required: ['agentId'],
  } as const;

  app.get<{ Params: { agentId: string } }>(
    `${ACTIONS_API_PREFIX}/question/:agentId`,
    { schema: { params } },
    async (request, reply) => {
      const session = sessionOf(request.params.agentId);
      if (!session) return reply.code(404).send({ error: 'No such agent' });
      await relay(reply, `/pregunta?session=${encodeURIComponent(session)}`);
    },
  );

  app.post<{ Params: { agentId: string }; Body: { text?: unknown } }>(
    `${ACTIONS_API_PREFIX}/answer/:agentId`,
    { schema: { params } },
    async (request, reply) => {
      if (!isSameOriginPost(request.headers.origin, request.headers.host)) {
        return reply.code(403).send({ error: 'Forbidden origin' });
      }
      const text = typeof request.body?.text === 'string' ? request.body.text.trim() : '';
      if (!text || text.length > MAX_ANSWER_LENGTH) {
        return reply.code(400).send({ error: `1 to ${MAX_ANSWER_LENGTH} characters` });
      }
      const session = sessionOf(request.params.agentId);
      if (!session) return reply.code(404).send({ error: 'No such agent' });
      await relay(reply, '/responder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session, text }),
      });
    },
  );
}
