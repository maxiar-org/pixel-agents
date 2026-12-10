/**
 * [fork patch 5] Talks to the server's /api/actions relay (server/src/actionsRoutes.ts):
 * the question a waiting push-provider agent asked, and the human's answer.
 */

export const MAX_ANSWER_LENGTH = 4000;

export interface AgentQuestion {
  /** The work item, e.g. "agent-playground#11" */
  key: string;
  /** Where the question lives (GitHub) */
  url: string;
  /** The agent's own words; may be empty */
  question: string;
}

export type AnswerResult = { ok: true } | { ok: false; error: string };

/** null when this agent has nothing to answer (or the feature is off). */
export async function fetchQuestion(
  agentId: number,
  fetchImpl: typeof fetch = fetch,
): Promise<AgentQuestion | null> {
  try {
    const res = await fetchImpl(`/api/actions/question/${String(agentId)}`);
    if (!res.ok) return null;
    const body = (await res.json()) as Partial<AgentQuestion>;
    if (typeof body.key !== 'string' || typeof body.url !== 'string') return null;
    return { key: body.key, url: body.url, question: String(body.question ?? '') };
  } catch {
    return null;
  }
}

const ERRORS: Record<number, string> = {
  400: 'The answer must have 1 to 4000 characters.',
  403: 'Refused: open the office from its own address.',
  404: 'This agent is no longer waiting.',
  409: 'Already answered (needs:human was removed).',
};

export async function sendAnswer(
  agentId: number,
  text: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AnswerResult> {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_ANSWER_LENGTH) return { ok: false, error: ERRORS[400] };
  try {
    const res = await fetchImpl(`/api/actions/answer/${String(agentId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: trimmed }),
    });
    if (res.ok) return { ok: true };
    return { ok: false, error: ERRORS[res.status] ?? 'Could not send it. Try again.' };
  } catch {
    return { ok: false, error: 'Could not send it. Try again.' };
  }
}
