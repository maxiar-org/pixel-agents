import { useEffect, useState } from 'react';

import { Button } from '../../components/ui/Button.js';
import type { AgentQuestion } from './answerApi.js';
import { fetchQuestion, MAX_ANSWER_LENGTH, sendAnswer } from './answerApi.js';

/**
 * [fork patch 5] Under a selected agent that is waiting for input: the question it
 * asked, a link to where it lives, and a box to answer it. Renders nothing when
 * the server has no question for this agent (Claude agents, the feature off, or
 * the agent no longer waiting).
 */
export function AnswerPanel({ agentId }: { agentId: number }) {
  const [question, setQuestion] = useState<AgentQuestion | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetchQuestion(agentId).then((q) => {
      if (alive) setQuestion(q);
    });
    return () => {
      alive = false;
    };
  }, [agentId]);

  if (!question) return null;

  const submit = async () => {
    setSending(true);
    setError(null);
    const result = await sendAnswer(agentId, text);
    setSending(false);
    if (result.ok) setSent(true);
    else setError(result.error);
  };

  return (
    <div
      className="pixel-panel flex flex-col gap-4 px-8 py-6 mt-4 w-xs whitespace-normal text-left"
      // The office canvas handles clicks and keys (select, pan, shortcuts):
      // typing an answer must not reach it.
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      data-testid="answer-panel"
    >
      <a
        href={question.url}
        target="_blank"
        rel="noreferrer"
        className="text-sm text-accent-bright underline leading-none"
      >
        {question.key} · open on GitHub
      </a>
      {question.question && (
        <div className="text-sm leading-tight max-h-[160px] overflow-y-auto whitespace-pre-wrap break-words">
          {question.question}
        </div>
      )}
      {sent ? (
        <span className="text-sm leading-none">Sent. The agent picks it up on the next cycle.</span>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={MAX_ANSWER_LENGTH}
            rows={3}
            placeholder="Your answer"
            aria-label="Answer to the agent"
            className="bg-bg-dark border-2 border-border px-6 py-2 text-sm text-text rounded-none outline-none focus:border-accent resize-y"
          />
          {error && <span className="text-2xs text-danger leading-none">{error}</span>}
          <Button size="sm" type="submit" variant="accent" disabled={sending || !text.trim()}>
            {sending ? 'Sending…' : 'Answer'}
          </Button>
        </form>
      )}
    </div>
  );
}
