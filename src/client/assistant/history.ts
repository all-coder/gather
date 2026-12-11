import { z } from 'zod'
import { conversationSchema, type Conversation } from '../../shared/assistant'

const savedSchema = z.object({ activeId: z.string(), conversations: z.array(conversationSchema).max(10) })
export type SavedConversations = z.infer<typeof savedSchema>
const key = (eventId: string): string => `gather.assistant.v1.${encodeURIComponent(eventId)}`
export function newConversation(eventId: string): Conversation {
  return { id: crypto.randomUUID(), eventId, title: 'New conversation', updatedAt: new Date().toISOString(), draft: '', messages: [] }
}
export function loadConversations(eventId: string): SavedConversations {
  const raw = localStorage.getItem(key(eventId))
  if (!raw) { const conversation = newConversation(eventId); return { activeId: conversation.id, conversations: [conversation] } }
  const saved = savedSchema.parse(JSON.parse(raw))
  const conversations = saved.conversations.filter((conversation) => conversation.eventId === eventId)
  if (!conversations.length) { const conversation = newConversation(eventId); return { activeId: conversation.id, conversations: [conversation] } }
  return { conversations, activeId: conversations.some((conversation) => conversation.id === saved.activeId) ? saved.activeId : conversations[0].id }
}
export function persistConversations(eventId: string, value: SavedConversations): void {
  localStorage.setItem(key(eventId), JSON.stringify(value))
}
