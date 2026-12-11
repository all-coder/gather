import { useEffect, useRef } from 'react'
import type { ChatMessage } from '../../../shared/assistant'
import { AssistantQueryCard, AssistantQueryFailureCard } from './QueryCard'
import { AssistantSuggestions } from './Suggestions'

export function AssistantConversation({ messages, busy, status, send, starters }: { messages: ChatMessage[]; busy: boolean; status: string; send: (prompt: string) => void; starters: string[] }): React.JSX.Element {
  const scroll = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const last = messages.at(-1)
  useEffect(() => {
    if (pinned.current) scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: 'instant' })
  }, [messages.length, last?.text, last?.queries.length, last?.actions.length, status])
  return <div ref={scroll} className="assistant-conversation" role="log" aria-label="Conversation" aria-busy={busy} onScroll={() => {
    const element = scroll.current
    if (element) pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
  }}>
    {!messages.length && <AssistantSuggestions actions={starters.map((prompt) => ({ label: prompt, prompt }))} disabled={busy} send={send} />}
    {messages.map((message) => <article key={message.id} className={`assistant-message assistant-message-${message.role}`} aria-label={message.role === 'user' ? 'You' : 'Assistant'}>
      {message.role === 'user' ? <p>{message.text}</p> : <>
        {message.queries.map((query) => <AssistantQueryCard key={query.id} query={query} />)}
        {message.queryErrors?.map((query) => <AssistantQueryFailureCard key={query.id} query={query} />)}
        {message.text && <p>{message.text}</p>}
        {message.error && <p className="form-error" role="alert">{message.error}</p>}
        {message.interrupted && !busy && <small className="muted">Response stopped before completion.</small>}
        {!!message.actions.length && <AssistantSuggestions actions={message.actions} disabled={busy} send={send} />}
      </>}
    </article>)}
    {busy && <p className="assistant-progress" role="status">{status || 'Working…'}</p>}
  </div>
}
