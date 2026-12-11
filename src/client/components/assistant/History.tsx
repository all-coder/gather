import type { Conversation } from '../../../shared/assistant'

export function AssistantHistory({ conversations, activeId, open }: { conversations: Conversation[]; activeId?: string; open: (id: string) => void }): React.JSX.Element {
  return <div className="assistant-history" role="group" aria-label="Conversations for this event">{conversations.map((conversation) => <button key={conversation.id} type="button" aria-current={conversation.id === activeId ? 'true' : undefined} onClick={() => open(conversation.id)}><span>{conversation.title}</span><small>{new Date(conversation.updatedAt).toLocaleDateString()}</small></button>)}</div>
}
