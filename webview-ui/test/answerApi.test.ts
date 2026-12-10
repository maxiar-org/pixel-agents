import { describe, expect, it, vi } from 'vitest';

import { fetchQuestion, sendAnswer } from '../src/office/answer/answerApi.js';

const json = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('answer api (fork patch 5)', () => {
  it('reads the question of a waiting agent', async () => {
    const f = json(200, { key: 'a#11', url: 'https://github.com/x', question: '¿Manual?' });
    expect(await fetchQuestion(3, f)).toEqual({
      key: 'a#11',
      url: 'https://github.com/x',
      question: '¿Manual?',
    });
    expect(f).toHaveBeenCalledWith('/api/actions/question/3');
  });

  it('has nothing to show when the agent is not waiting, the feature is off or the reply is odd', async () => {
    expect(await fetchQuestion(3, json(404, {}))).toBeNull();
    expect(await fetchQuestion(3, json(200, { nope: 1 }))).toBeNull();
    expect(
      await fetchQuestion(
        3,
        vi.fn(async () => Promise.reject(new Error('offline'))),
      ),
    ).toBeNull();
  });

  it('posts the trimmed answer', async () => {
    const f = json(200, { url: 'x' });
    expect(await sendAnswer(3, '  dale  ', f)).toEqual({ ok: true });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/actions/answer/3');
    expect(JSON.parse(init.body as string)).toEqual({ text: 'dale' });
  });

  it('explains a refusal, and never posts an empty answer', async () => {
    const f = json(409, {});
    expect(await sendAnswer(3, 'hola', f)).toEqual({
      ok: false,
      error: expect.stringContaining('Already answered'),
    });
    const g = json(200, {});
    expect((await sendAnswer(3, '   ', g)).ok).toBe(false);
    expect(g).not.toHaveBeenCalled();
  });
});
