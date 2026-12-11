import { useEffect, useRef } from 'react'
import type { ChatMessage } from '../../../shared/assistant'
import { AssistantQueryCard, AssistantQueryFailureCard } from './QueryCard'
import { AssistantSuggestions } from './Suggestions'
import { AssistantComponent } from './StructuredOutput'
import type { AgentInteraction } from '../../../shared/agent'
import { AssistantMarkdown } from './Markdown'

export function AssistantConversation({ messages, busy, status, send, starters, sessionId, interact, editEmailDraft }: { messages: ChatMessage[]; busy: boolean; status: string; send: (prompt: string) => void; starters: string[]; sessionId: string | null; interact: (interaction: AgentInteraction) => void; editEmailDraft: (id: string, subject: string, body: string) => void }): React.JSX.Element {
  const scroll = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const last = messages.at(-1)
  useEffect(() => {
    if (pinned.current) scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: 'instant' })
  }, [messages.length, last?.text, last?.queries.length, last?.actions.length, last?.components?.length, status])
  return <div ref={scroll} className="assistant-conversation" role="log" aria-label="Conversation" aria-busy={busy} onScroll={() => {
    const element = scroll.current
    if (element) pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
  }}>
    {!messages.length && <AssistantSuggestions actions={starters.map((prompt) => ({ label: prompt, prompt }))} disabled={busy} send={send} />}
    {messages.map((message) => <article key={message.id} className={`assistant-message assistant-message-${message.role}`} aria-label={message.role === 'user' ? 'You' : 'Assistant'}>
      {message.role === 'user' ? <p>{message.text}</p> : <>
        {message.text && (message.components?.some((output) => ['selection', 'input', 'confirmation'].includes(output.type)) && message.text.split(/\s+/).length > 100 ? <details className="assistant-response-context"><summary>Context for this decision</summary><AssistantMarkdown text={message.text} /></details> : <AssistantMarkdown text={message.text} />)}
        {message.components?.map((output) => <AssistantComponent key={output.id} output={output} busy={busy} sessionId={sessionId} interact={interact} send={send} editEmailDraft={editEmailDraft} />)}
        {message.error && <p className="form-error" role="alert">{message.error}</p>}
        {message.interrupted && !busy && <small className="muted">Response stopped before completion.</small>}
        {(message.queries.length > 0 || !!message.queryErrors?.length) && <details className="assistant-database-operations">
          <summary>Database operations · {message.queries.length} {message.queries.length === 1 ? 'query' : 'queries'} · {message.queries.reduce((sum, query) => sum + query.durationMs, 0).toFixed(1)} ms{message.queryErrors?.length ? ` · ${message.queryErrors.length} failed/rejected` : ''}</summary>
          {message.queries.map((query) => <AssistantQueryCard key={query.id} query={query} />)}
          {message.queryErrors?.map((query) => <AssistantQueryFailureCard key={query.id} query={query} />)}
        </details>}
        {!!message.actions.length && <AssistantSuggestions actions={message.actions} disabled={busy} send={send} />}
      </>}
    </article>)}
    {busy && <p className="assistant-progress" role="status">{status || 'Working…'}</p>}
  </div>
}
