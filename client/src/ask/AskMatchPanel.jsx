import { useId, useRef, useState } from 'react';
import { CircleHelp, LoaderCircle, Send, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import api from '../api/client';
import {
  askMatchErrorMessage,
  normalizeAskMatchResponse,
  validateAskQuestion
} from './askMatchState';

export default function AskMatchPanel({ matchId, user }) {
  const inputId = useId();
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState([]);
  const [busy, setBusy] = useState(false);
  const [validationError, setValidationError] = useState('');
  const busyRef = useRef(false);
  const messageId = useRef(0);

  async function submitQuestion(event) {
    event.preventDefault();
    if (busyRef.current) return;

    const validation = validateAskQuestion(question);
    if (validation) {
      setValidationError(validation);
      return;
    }

    const submittedQuestion = question.trim();
    const id = ++messageId.current;
    busyRef.current = true;
    setBusy(true);
    setValidationError('');
    setMessages(current => [...current, { id, question: submittedQuestion, state: 'loading' }]);

    try {
      const { data } = await api.post(`/matches/${encodeURIComponent(matchId)}/ask`, { question: submittedQuestion });
      const result = normalizeAskMatchResponse(data);
      if (!result) {
        setMessages(current => current.map(message => message.id === id
          ? { ...message, state: 'error', error: 'The match service returned an unreadable response. Please try again.' }
          : message));
        return;
      }
      setMessages(current => current.map(message => message.id === id
        ? { ...message, state: 'answered', ...result }
        : message));
      setQuestion('');
    } catch (error) {
      setMessages(current => current.map(message => message.id === id
        ? { ...message, state: 'error', error: askMatchErrorMessage(error) }
        : message));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="ask-match-title" className="mt-5 rounded-2xl border border-white/10 bg-[#0c1b16] p-5 shadow-lg sm:p-6">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-lime-300/20 bg-lime-300/10 text-lime-300">
          <Sparkles size={18} aria-hidden="true" />
        </span>
        <div>
          <p className="font-mono text-[10px] tracking-widest text-lime-300">ASK THE MATCH</p>
          <h2 id="ask-match-title" className="mt-1 text-lg font-semibold">Get an answer from match data</h2>
          <p className="mt-1 text-xs leading-5 text-slate-400">Ask about the current score, top scorer, or recent deliveries.</p>
        </div>
      </div>

      {!user ? (
        <div className="mt-5 rounded-xl border border-white/10 bg-black/10 p-4 text-sm text-slate-300">
          <p>Log in to ask a question about the match.</p>
          <Link to="/login" className="mt-3 inline-flex rounded-lg bg-lime-300 px-4 py-2 text-sm font-semibold text-[#10200e] hover:bg-lime-200">Log in</Link>
        </div>
      ) : (
        <>
          <div className="mt-5 space-y-4" aria-label="Ask Match conversation">
            {messages.length === 0 ? (
              <p className="flex items-start gap-2 rounded-xl border border-white/5 bg-black/10 p-4 text-xs leading-5 text-slate-400">
                <CircleHelp size={15} className="mt-0.5 shrink-0 text-lime-300" aria-hidden="true" />
                Try "Who is the top scorer?" or "What happened in the last over?"
              </p>
            ) : messages.map(message => (
              <article key={message.id} aria-label="Question and answer" className="space-y-2">
                <div className="ml-auto max-w-[90%] rounded-2xl rounded-br-sm border border-lime-300/20 bg-lime-300/10 px-4 py-3 text-sm text-lime-50 sm:max-w-[80%]">
                  <p className="mb-1 font-mono text-[9px] tracking-wider text-lime-300">YOUR QUESTION</p>
                  <p className="whitespace-pre-wrap break-words">{message.question}</p>
                </div>
                {message.state === 'loading' ? (
                  <div role="status" className="flex max-w-[90%] items-center gap-2 rounded-2xl rounded-bl-sm border border-white/10 bg-[#101f17] px-4 py-3 text-xs text-slate-300 sm:max-w-[80%]">
                    <LoaderCircle size={14} className="animate-spin text-lime-300" aria-hidden="true" />
                    Checking the stored match data...
                  </div>
                ) : message.state === 'error' ? (
                  <div role="alert" className="max-w-[90%] rounded-2xl rounded-bl-sm border border-rose-400/20 bg-rose-400/10 px-4 py-3 text-xs leading-5 text-rose-200 sm:max-w-[80%]">
                    {message.error}
                  </div>
                ) : (
                  <div className="max-w-[90%] rounded-2xl rounded-bl-sm border border-white/10 bg-[#101f17] px-4 py-3 text-sm leading-6 text-slate-200 sm:max-w-[80%]" aria-live="polite">
                    <p className="mb-1 font-mono text-[9px] tracking-wider text-slate-400">
                      {message.supported ? 'AI EXPLANATION · MATCH DATA' : 'MATCH DATA · UNSUPPORTED'}
                    </p>
                    <p className="whitespace-pre-wrap break-words">{message.answer}</p>
                  </div>
                )}
              </article>
            ))}
          </div>

          <form onSubmit={submitQuestion} className="mt-5 border-t border-white/10 pt-4">
            <label htmlFor={inputId} className="mb-2 block text-xs font-medium text-slate-300">Your question</label>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <textarea
                id={inputId}
                value={question}
                onChange={event => {
                  setQuestion(event.target.value);
                  if (validationError) setValidationError('');
                }}
                maxLength={500}
                rows={2}
                placeholder="Ask about this match..."
                aria-describedby={`${inputId}-count${validationError ? ` ${inputId}-error` : ''}`}
                aria-invalid={Boolean(validationError)}
                className="min-h-12 w-full resize-y rounded-xl border border-white/10 bg-[#071310] px-3 py-3 text-sm text-white outline-none placeholder:text-slate-600 focus:border-lime-300 sm:flex-1"
              />
              <button
                type="submit"
                disabled={busy || !question.trim()}
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-lime-300 px-5 py-3 text-sm font-bold text-[#10200e] transition hover:bg-lime-200 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
                {busy ? 'Asking...' : 'Send'}
              </button>
            </div>
            <div className="mt-2 flex items-start justify-between gap-3">
              {validationError ? (
                <p id={`${inputId}-error`} role="alert" className="text-xs text-rose-200">{validationError}</p>
              ) : <span />}
              <span id={`${inputId}-count`} className="shrink-0 text-[10px] font-mono text-slate-500">{question.length}/500</span>
            </div>
          </form>
        </>
      )}
    </section>
  );
}
