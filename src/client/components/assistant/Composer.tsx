import { ArrowUp, Square } from 'lucide-react'
import { Button } from '../ui'

export function AssistantComposer({ draft, setDraft, send, stop, busy, disabled }: { draft: string; setDraft: (draft: string) => void; send: (text: string) => void; stop: () => void; busy: boolean; disabled: boolean }): React.JSX.Element {
  return <form onSubmit={(event) => { event.preventDefault(); if (!busy && !disabled) send(draft) }}>
    <label className="sr-only" htmlFor="assistant-prompt">Ask about your event</label>
    <textarea id="assistant-prompt" value={draft} maxLength={4000} placeholder="Ask about your event…" onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!busy && !disabled) send(draft) }
    }} />
    {busy ? <Button variant="primary" type="button" className="icon-button" aria-label="Stop generation" title="Stop generation" onClick={stop}><Square size={14} /></Button>
      : <Button variant="primary" type="submit" className="icon-button" aria-label="Send prompt" title="Send prompt" disabled={disabled || !draft.trim()}><ArrowUp size={17} /></Button>}
  </form>
}
