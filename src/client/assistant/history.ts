import { z } from 'zod'
import { conversationSchema, type Conversation } from '../../shared/assistant'

const savedSchema = z.object({ activeId: z.string(), conversations: z.array(conversationSchema).max(10) })
export type SavedConversations = z.infer<typeof savedSchema>
const key = (eventId: string): string => `gather.assistant.v1.${encodeURIComponent(eventId)}`
// Module memory belongs to this page instance. Reloads/new tabs start fresh;
// React remounts and panel switches keep the active event conversations.
export const activeConversations: Record<string, SavedConversations> = {}
export function newConversation(eventId: string): Conversation {
  return { id: crypto.randomUUID(), eventId, title: 'New conversation', updatedAt: new Date().toISOString(), draft: '', messages: [] }
}
export function loadConversations(eventId: string): SavedConversations {
  const raw = localStorage.getItem(key(eventId))
  if (!raw) { const conversation = newConversation(eventId); return { activeId: conversation.id, conversations: [conversation] } }
  const saved = savedSchema.parse(JSON.parse(raw))
  const conversations = saved.conversations.filter((conversation) => conversation.eventId === eventId)
  const conversation = newConversation(eventId)
  return { activeId: conversation.id, conversations: [conversation, ...conversations.filter((item) => item.messages.length)] }
}
export function persistConversations(eventId: string, value: SavedConversations): void {
  localStorage.setItem(key(eventId), JSON.stringify({ ...value, conversations: value.conversations.filter((conversation) => conversation.eventId === eventId && conversation.messages.length).slice(0, 10) }))
}
