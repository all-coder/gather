import { useState } from 'react'
import { History, SquarePen, Sparkles, X } from 'lucide-react'
import { useNodes, useWorkspace } from '../context/WorkspaceContext'
import { Button } from './ui'
import { AssistantConversation } from './assistant/Conversation'
import { AssistantHistory } from './assistant/History'
import { AssistantComposer } from './assistant/Composer'

export function AssistantSidebar(): React.JSX.Element {
  const { event, assistantContextId, assistant, closePanels } = useWorkspace()
  const nodes = useNodes()
  const [historyOpen, setHistoryOpen] = useState(false)
  const subject = nodes.find((node) => node.id === assistantContextId)?.name ?? event?.shortName ?? 'this event'
  const send = (prompt: string): void => { setHistoryOpen(false); void assistant.send(prompt) }
  return <section className="assistant-sidebar" aria-label="AI assistant">
    <div className="panel-title"><span><Sparkles size={17} />Assistant</span><div className="assistant-header-controls">
      <Button variant="ghost" className="icon-button" aria-label="Conversation history" aria-expanded={historyOpen} aria-controls="assistant-history" onClick={() => setHistoryOpen(!historyOpen)}><History size={16} /></Button>
      <Button variant="ghost" className="icon-button" aria-label="New conversation" disabled={!event} onClick={() => { assistant.createConversation(); setHistoryOpen(false) }}><SquarePen size={16} /></Button>
      <Button variant="ghost" className="icon-button" aria-label="Close assistant" onClick={closePanels}><X size={17} /></Button>
    </div></div>
    {historyOpen && <div id="assistant-history"><AssistantHistory conversations={assistant.conversations} activeId={assistant.conversation?.id} open={(id) => { assistant.openConversation(id); setHistoryOpen(false) }} /></div>}
    <AssistantConversation key={assistant.conversation?.id ?? event?.id} messages={assistant.conversation?.messages ?? []} busy={assistant.busy} status={assistant.status} send={send} sessionId={assistant.sessionId} interact={assistant.interact} editEmailDraft={assistant.editEmailDraft} starters={[`Who is responsible for ${subject}?`, `Check overlapping assignments for ${subject}.`, `What commitments are outstanding for ${subject}?`]} />
    <div className="assistant-composer"><AssistantComposer draft={assistant.conversation?.draft ?? ''} setDraft={assistant.setDraft} send={send} stop={assistant.stop} busy={assistant.busy} disabled={!event || !assistant.conversation} />
      {assistant.storageError && <p className="form-error" role="alert">{assistant.storageError}</p>}
    </div>
  </section>
}
