import { memo, useEffect, useRef } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ChatMessage } from '../../../shared/assistant'
import { AssistantQueryCard, AssistantQueryFailureCard } from './QueryCard'
import { AssistantSuggestions } from './Suggestions'

const markdownComponents: Components = {
  pre: ({ children }) => <pre tabIndex={0} role="region" aria-label="Code block">{children}</pre>,
  table: ({ children }) => <div className="assistant-markdown-table" tabIndex={0} role="region" aria-label="Response table"><table>{children}</table></div>
}

const AssistantMarkdown = memo(function AssistantMarkdown({ text }: { text: string }): React.JSX.Element {
  // Parse the accumulated source on each text change, including unfinished streamed Markdown.
  // Keep the default safe URL handling; never enable raw HTML or remote images.
  return <div className="assistant-markdown"><Markdown remarkPlugins={[remarkGfm]} components={markdownComponents} skipHtml disallowedElements={['img']}>{text}</Markdown></div>
})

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
        {message.text && <AssistantMarkdown text={message.text} />}
        {message.error && <p className="form-error" role="alert">{message.error}</p>}
        {message.interrupted && !busy && <small className="muted">Response stopped before completion.</small>}
        {!!message.actions.length && <AssistantSuggestions actions={message.actions} disabled={busy} send={send} />}
      </>}
    </article>)}
    {busy && <p className="assistant-progress" role="status">{status || 'Working…'}</p>}
  </div>
}
