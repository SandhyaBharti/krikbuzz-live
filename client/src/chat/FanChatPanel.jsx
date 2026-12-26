import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { LoaderCircle, MessageCircle, Send } from 'lucide-react';
import { Link } from 'react-router-dom';
import api from '../api/client';
import { chatErrorMessage, isCurrentChatRequest, loadChatCatchUp, mergeChatMessages, validateChatText } from './chatState';

function messageTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Time unavailable' : date.toLocaleString();
}

async function fetchChatPage(matchId, cursor) {
  const query = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
  const { data } = await api.get(`/matches/${encodeURIComponent(matchId)}/chat?limit=50${query}`);
  return data;
}

export default function FanChatPanel({ matchId, user, chatEvents = [], refreshKey = 0 }) {
  const inputId = useId();
  const [text, setText] = useState('');
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(Boolean(user));
  const [historyError, setHistoryError] = useState('');
  const [nextCursor, setNextCursor] = useState(null);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const [sendError, setSendError] = useState('');
  const [busy, setBusy] = useState(false);
  const [validationError, setValidationError] = useState('');
  const busyRef = useRef(false);
  const historyRequestRef = useRef(0);
  const activeRef = useRef(true);
  const sessionRef = useRef(0);
  const anchorsRef = useRef(null);
  const olderBusyRef = useRef(false);
  const listRef = useRef(null);
  const scrollSnapshotRef = useRef(null);

  useEffect(() => {
    activeRef.current = true;
    sessionRef.current += 1;
    anchorsRef.current = null;
    olderBusyRef.current = false;
    busyRef.current = false;
    setBusy(false);
    scrollSnapshotRef.current = null;
    setMessages([]);
    setNextCursor(null);
    setOlderLoading(false);
    setOlderError('');
    setText('');
    setSendError('');
    setHistoryError('');
    return () => {
      activeRef.current = false;
      sessionRef.current += 1;
      historyRequestRef.current += 1;
    };
  }, [matchId, user]);

  useEffect(() => {
    if (!user) {
      setMessages([]);
      setLoading(false);
      return undefined;
    }
    const requestId = ++historyRequestRef.current;
    let cancelled = false;
    setLoading(true);
    setHistoryError('');
    const isCurrent = () => isCurrentChatRequest(requestId, historyRequestRef.current, cancelled);
    loadChatCatchUp(cursor => fetchChatPage(matchId, cursor), anchorsRef.current, isCurrent).then(result => {
      if (!result || !isCurrent()) return;
      if (anchorsRef.current === null) setNextCursor(result.newestPage.nextCursor ?? null);
      anchorsRef.current = result.newestPage.messages.map(message => message.id);
      setMessages(current => mergeChatMessages(current, result.messages, matchId));
    }).catch(error => {
      if (!isCurrentChatRequest(requestId, historyRequestRef.current, cancelled)) return;
      setHistoryError(error?.response?.status === 401
        ? 'Your session has expired. Log in again to load chat.'
        : 'Chat history could not be loaded. Please try again.');
    }).finally(() => {
      if (isCurrentChatRequest(requestId, historyRequestRef.current, cancelled)) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [matchId, refreshKey, retryKey, user]);

  async function loadOlder() {
    if (!nextCursor || olderBusyRef.current) return;
    const session = sessionRef.current;
    olderBusyRef.current = true;
    setOlderLoading(true);
    setOlderError('');
    try {
      const page = await fetchChatPage(matchId, nextCursor);
      if (session !== sessionRef.current) return;
      if (!Array.isArray(page?.messages) || page.nextCursor === nextCursor) throw new Error('Invalid chat history');
      if (listRef.current) scrollSnapshotRef.current = { top: listRef.current.scrollTop, height: listRef.current.scrollHeight };
      setMessages(current => mergeChatMessages(current, page.messages, matchId));
      setNextCursor(page.nextCursor ?? null);
    } catch {
      if (session === sessionRef.current) setOlderError('Older messages could not be loaded. Please try again.');
    } finally {
      if (session === sessionRef.current) {
        olderBusyRef.current = false;
        setOlderLoading(false);
      }
    }
  }

  useEffect(() => {
    if (!chatEvents.length) return;
    setMessages(current => mergeChatMessages(current, chatEvents, matchId));
  }, [chatEvents, matchId]);

  useLayoutEffect(() => {
    const snapshot = scrollSnapshotRef.current;
    if (snapshot && listRef.current) {
      listRef.current.scrollTop = snapshot.top + listRef.current.scrollHeight - snapshot.height;
      scrollSnapshotRef.current = null;
    }
  }, [messages]);

  async function submitMessage(event) {
    event.preventDefault();
    if (busyRef.current) return;
    const invalid = validateChatText(text);
    if (invalid) {
      setValidationError(invalid);
      return;
    }
    const submittedText = text.trim();
    const session = sessionRef.current;
    busyRef.current = true;
    setBusy(true);
    setSendError('');
    setValidationError('');
    try {
      const { data } = await api.post(`/matches/${encodeURIComponent(matchId)}/chat`, { text: submittedText });
      const savedMessage = data?.message;
      if (!savedMessage) throw new Error('Invalid chat response');
      if (activeRef.current && session === sessionRef.current) {
        setMessages(current => mergeChatMessages(current, savedMessage, matchId));
        setText('');
      }
    } catch (error) {
      if (activeRef.current && session === sessionRef.current) setSendError(chatErrorMessage(error));
    } finally {
      if (session === sessionRef.current) busyRef.current = false;
      if (activeRef.current && session === sessionRef.current) setBusy(false);
    }
  }

  return (
    <section aria-labelledby="fan-chat-title" className="mt-5 rounded-2xl border border-white/10 bg-[#0c1b16] p-5 shadow-lg sm:p-6">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-lime-300/20 bg-lime-300/10 text-lime-300">
          <MessageCircle size={18} aria-hidden="true" />
        </span>
        <div>
          <p className="font-mono text-[10px] tracking-widest text-lime-300">FAN CHAT</p>
          <h2 id="fan-chat-title" className="mt-1 text-lg font-semibold">Match conversation</h2>
          <p className="mt-1 text-xs leading-5 text-slate-400">Share a message with fans following this match.</p>
        </div>
      </div>

      {!user ? (
        <div className="mt-5 rounded-xl border border-white/10 bg-black/10 p-4 text-sm text-slate-300">
          <p>Log in to join the fan conversation.</p>
          <Link to="/login" className="mt-3 inline-flex rounded-lg bg-lime-300 px-4 py-2 text-sm font-semibold text-[#10200e] hover:bg-lime-200">Log in</Link>
        </div>
      ) : (
        <>
          {nextCursor && <button type="button" onClick={loadOlder} disabled={olderLoading} className="mt-4 text-sm text-lime-300 disabled:opacity-50">{olderLoading ? 'Loading older messages…' : 'Load older messages'}</button>}
          {olderError && <p role="alert" className="mt-2 text-xs text-rose-200">{olderError}</p>}
          <div ref={listRef} className="mt-5 max-h-96 min-h-24 space-y-3 overflow-y-auto rounded-xl border border-white/5 bg-black/10 p-3" aria-label="Fan chat messages" aria-live="polite">
            {loading && messages.length === 0 ? (
              <p role="status" className="flex items-center justify-center gap-2 py-8 text-sm text-slate-400"><LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> Loading chat...</p>
            ) : messages.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">No messages yet. Start the conversation.</p>
            ) : messages.map(message => (
              <article key={message.id} className="rounded-xl border border-white/5 bg-[#101f17] px-3 py-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <strong className="text-xs text-lime-200">{message.user.name}</strong>
                  <time dateTime={message.createdAt} className="text-[10px] text-slate-500">{messageTime(message.createdAt)}</time>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-5 text-slate-200">{message.text}</p>
              </article>
            ))}
          </div>
          {historyError && <p role="alert" className="mt-2 text-xs text-rose-200">{historyError}</p>}
          {historyError && <button type="button" onClick={() => setRetryKey(key => key + 1)} className="mt-2 text-sm text-lime-300">Retry chat history</button>}
          <form onSubmit={submitMessage} className="mt-4 border-t border-white/10 pt-4">
            <label htmlFor={inputId} className="mb-2 block text-xs font-medium text-slate-300">Your message</label>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <textarea
                id={inputId}
                value={text}
                onChange={event => {
                  setText(event.target.value);
                  if (validationError) setValidationError('');
                  if (sendError) setSendError('');
                }}
                maxLength={500}
                rows={2}
                placeholder="Write a message to the fans..."
                aria-describedby={`${inputId}-count${validationError ? ` ${inputId}-error` : ''}`}
                aria-invalid={Boolean(validationError)}
                className="min-h-12 w-full resize-y rounded-xl border border-white/10 bg-[#071310] px-3 py-3 text-sm text-white outline-none placeholder:text-slate-600 focus:border-lime-300 sm:flex-1"
              />
              <button type="submit" disabled={busy || !text.trim()} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-lime-300 px-5 py-3 text-sm font-bold text-[#10200e] transition hover:bg-lime-200 disabled:cursor-not-allowed disabled:opacity-50">
                {busy ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
                {busy ? 'Sending...' : 'Send'}
              </button>
            </div>
            <div className="mt-2 flex items-start justify-between gap-3">
              <div>{validationError && <p id={`${inputId}-error`} role="alert" className="text-xs text-rose-200">{validationError}</p>}{sendError && <p role="alert" className="text-xs text-rose-200">{sendError}</p>}</div>
              <span id={`${inputId}-count`} className="shrink-0 text-[10px] font-mono text-slate-500">{text.length}/500</span>
            </div>
          </form>
        </>
      )}
    </section>
  );
}
