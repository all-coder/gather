import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AssistantEvent, ChatMessage, Conversation } from '../../shared/assistant'
import { streamAssistant } from './api'
import { activeConversations, loadConversations, newConversation, persistConversations, type SavedConversations } from './history'

import type { AgentInteraction } from '../../shared/agent'
import { choiceLabel } from '../lib/assistantDates'

type Store = Record<string, SavedConversations>
interface Running { eventId: string; conversationId: string; messageId: string; controller: AbortController }
export function useAssistant(eventId: string, selectedId: string | null) {
  const [store, setStore] = useState<Store>(() => ({ ...activeConversations }))
  const [running, setRunning] = useState<Running | null>(null)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const [storageError, setStorageError] = useState('')
  const pending = useRef<Running | null>(null)
  const latest = useRef(store)
  latest.current = store
  useLayoutEffect(() => {
    for (const [id, saved] of Object.entries(store)) activeConversations[id] = saved
  }, [store])
  const update = useCallback((eventKey: string, conversationId: string, change: (conversation: Conversation) => Conversation): void => {
    setStore((previous) => {
      const saved = previous[eventKey]
      if (!saved) return previous
      return { ...previous, [eventKey]: { ...saved, conversations: saved.conversations.map((item) => item.id === conversationId ? change(item) : item) } }
    })
  }, [])
  const stop = useCallback((): void => {
    const task = pending.current
    if (!task) return
    task.controller.abort()
    update(task.eventId, task.conversationId, (conversation) => ({ ...conversation, messages: conversation.messages.map((message) => message.id === task.messageId ? { ...message, interrupted: true } : message) }))
    pending.current = null
    setRunning(null); setStatus('')
  }, [update])
  useEffect(() => {
    stop()
    if (!eventId) return
    if (latest.current[eventId]) return
    let saved: SavedConversations
    try { saved = activeConversations[eventId] ?? loadConversations(eventId) }
    catch {
      const conversation = newConversation(eventId)
      saved = { activeId: conversation.id, conversations: [conversation] }
      setStorageError('Saved conversations could not be read. This conversation is kept in memory until local storage is available.')
    }
    activeConversations[eventId] = saved
    setStore((previous) => previous[eventId] ? previous : { ...previous, [eventId]: saved })
  }, [eventId, stop])
  useEffect(() => () => pending.current?.controller.abort(), [])
  useEffect(() => {
    const persist = (): void => {
      try {
        for (const [id, saved] of Object.entries(latest.current)) persistConversations(id, saved)
        setStorageError('')
      } catch { setStorageError('Conversation history could not be saved on this device. Keep this tab open to retain it.') }
    }
    const timer = window.setTimeout(persist, 350)
    window.addEventListener('pagehide', persist)
    return () => { window.clearTimeout(timer); window.removeEventListener('pagehide', persist) }
  }, [store])
  const saved = store[eventId]
  const conversation = saved?.conversations.find((item) => item.id === saved.activeId)
  const setDraft = (draft: string): void => { if (conversation) update(eventId, conversation.id, (item) => ({ ...item, draft })) }
  const createConversation = (): void => {
    stop()
    const next = newConversation(eventId)
    setStore((previous) => ({ ...previous, [eventId]: { activeId: next.id, conversations: [next, ...(previous[eventId]?.conversations ?? []).filter((item) => item.messages.length).slice(0, 10)] } }))
  }
  const openConversation = (id: string): void => {
    stop()
    setStore((previous) => {
      const value = previous[eventId]
      return value?.conversations.some((item) => item.id === id) ? { ...previous, [eventId]: { ...value, activeId: id } } : previous
    })
  }
  const send = async (text: string, interaction?: AgentInteraction): Promise<void> => {
    const prompt = text.trim().slice(0, 4000)
    if (!prompt || !conversation || pending.current || !eventId) return
    const assistant: ChatMessage = { id: crypto.randomUUID(), role: 'assistant', text: '', queries: [], actions: [], interrupted: true }
    const user: ChatMessage = { id: crypto.randomUUID(), role: 'user', text: prompt, contextId: selectedId, queries: [], actions: [] }
    const task: Running = { eventId, conversationId: conversation.id, messageId: assistant.id, controller: new AbortController() }
    pending.current = task; setRunning(task); setStatus('Connecting…')
    const history = conversation.messages.filter((message) => message.text && !message.error && !message.interrupted).slice(-32).map((message) => ({ role: message.role, content: message.text.slice(0, 4000), contextId: message.contextId }))
    update(eventId, conversation.id, (item) => ({ ...item, title: item.messages.length ? item.title : prompt.slice(0, 80), draft: '', updatedAt: new Date().toISOString(), messages: [...item.messages, user, assistant].slice(-80) }))
    const modify = (change: (message: ChatMessage) => ChatMessage): void => update(task.eventId, task.conversationId, (item) => ({ ...item, messages: item.messages.map((message) => message.id === assistant.id ? change(message) : message) }))
    const receive = (event: AssistantEvent): void => {
      if (task.controller.signal.aborted) return
      if (event.type === 'agent_session') setSessionId(event.sessionId)
      else if (event.type === 'structured_output') modify((message) => ({ ...message, components: [...(message.components ?? []).filter((output) => output.id !== event.output.id), event.output] }))
      else if (event.type === 'interaction_status') update(task.eventId, task.conversationId, (item) => ({ ...item, messages: item.messages.map((message) => ({ ...message, components: message.components?.map((output) => output.id === event.id ? { ...output, status: event.status, ...(event.values ? { submittedValues: event.values } : {}) } : output) })) }))
      else if (event.type === 'graph_updated') window.dispatchEvent(new CustomEvent('gather:graph-updated', { detail: event }))
      else if (event.type === 'status' && pending.current === task) setStatus(event.message)
      else if (event.type === 'cypher_result') modify((message) => ({ ...message, queries: [...message.queries.filter((item) => item.id !== event.id), event] }))
      else if (event.type === 'cypher_error') modify((message) => ({ ...message, queryErrors: [...(message.queryErrors ?? []), event] }))
      else if (event.type === 'text_delta') modify((message) => ({ ...message, text: message.text + event.text }))
      else if (event.type === 'suggested_actions') modify((message) => ({ ...message, actions: event.actions }))
      else if (event.type === 'error') {
        modify((message) => ({ ...message, error: event.message, actions: [] }))
        if (interaction) update(task.eventId, task.conversationId, (item) => ({ ...item, messages: item.messages.map((message) => ({ ...message, components: message.components?.map((output) => output.id === interaction.id && output.status === 'pending' ? { ...output, status: 'failed' } : output) })) }))
      }
      else if (event.type === 'done') modify((message) => ({ ...message, interrupted: event.cancelled }))
    }
    try { await streamAssistant(eventId, { prompt, selectedId, history, conversationId: conversation.id, ...(interaction ? { interaction } : {}) }, task.controller.signal, receive) }
    catch (error) {
      if (!task.controller.signal.aborted) modify((message) => ({ ...message, error: error instanceof Error ? error.message : 'The assistant connection failed.', interrupted: false, actions: [] }))
      if (interaction) update(task.eventId, task.conversationId, (item) => ({ ...item, messages: item.messages.map((message) => ({ ...message, components: message.components?.map((output) => output.id === interaction.id && output.status === 'pending' ? { ...output, status: 'stale' } : output) })) }))
    } finally {
      if (pending.current === task) { pending.current = null; setRunning(null); setStatus('') }
    }
  }
  const interact = (interaction: AgentInteraction): void => {
    const output = conversation?.messages.flatMap((message) => message.components ?? []).find((item) => item.id === interaction.id)
    const labels = output?.type === 'selection' ? output.options.filter((option) => {
      const selected = interaction.values.selected
      return Array.isArray(selected) ? selected.includes(option.value) : selected === option.value
    }).map(choiceLabel).join(', ') : output?.type === 'input' ? output.fields.filter((field) => interaction.values[field.key]).map((field) => `${field.label}: ${interaction.values[field.key]}`).join('; ') : 'Continue'
    const prompt = interaction.action === 'confirm' ? 'Confirm these exact proposed changes.' : interaction.action === 'cancel' ? 'Cancel these proposed changes.' : `${output?.title ?? 'Response'}: ${labels}`
    void send(prompt, interaction)
  }
  const editEmailDraft = (id: string, subject: string, body: string): void => {
    if (!conversation) return
    update(eventId, conversation.id, (item) => ({ ...item, messages: item.messages.map((message) => ({ ...message, components: message.components?.map((output) => output.id === id && output.type === 'email_draft' ? { ...output, subject: subject.slice(0,240), body: body.slice(0,16000) } : output) })) }))
  }
  return { sessionId, interact, editEmailDraft, conversation, conversations: saved?.conversations.filter((item) => item.messages.length) ?? [], setDraft, createConversation, openConversation, send, stop, busy: !!running, status, storageError }
}
export type AssistantState = ReturnType<typeof useAssistant>
