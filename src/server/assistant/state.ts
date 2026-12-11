import { randomUUID } from 'node:crypto'
import type { StructuredOutput, AgentInteraction } from '../../shared/agent.ts'
import type { Dataset } from '../../shared/schema.ts'
import type { MutationQuery } from './operations.ts'
import { AssistantError } from './types.ts'
import { log } from '../diagnostics.ts'
import { ConversationRetrieval } from './retrieval.ts'

export interface PendingOperation {
  id: string; eventId: string; before: Dataset; after: Dataset; queries: MutationQuery[]; newEventId?: string
  status: 'pending' | 'executing' | 'confirmed' | 'cancelled' | 'failed'; expiresAt: number; summary: string[]; warnings: string[]
}
export interface AgentState {
  conversationId: string; sessionId: string; eventId: string; newEventId: string; touched: number; busy: boolean
  outputs: Map<string, StructuredOutput>; operations: Map<string, PendingOperation>
  objective: string; focusedIds: string[]; userProvided: string[]; retrieval: ConversationRetrieval; scheduleScope?: string; objectiveCompleted?: boolean; assumedUnavailableIds?: string[]
  facts: { interactionId: string; title: string; values: AgentInteraction['values']; labels: string[]; entityIds: string[] }[]
  completed: { operationId: string; eventId: string; summary: string[]; affectedIds: string[]; warnings: string[] }[]
  turns: { role: 'user' | 'assistant'; content: string }[]
}
const states = new Map<string, AgentState>()
const lifetime = 8 * 60 * 60 * 1000
export function agentState(sessionId: string, eventId: string, conversationId?: string): AgentState {
  const now = Date.now()
  for (const [key, state] of states) if (!state.busy && now - state.touched > lifetime) states.delete(key)
  const id = conversationId ?? randomUUID()
  const key = `${sessionId}:${eventId}:${id}`
  let state = states.get(key)
  if (!state) {
    if (states.size >= 200) throw new AssistantError('The agent session capacity is full. Restart the backend after saving your work.', 'STATE_LIMIT')
    state = { conversationId: id, sessionId, eventId, newEventId: `event-${randomUUID()}`, touched: now, busy: false, outputs: new Map(), operations: new Map(), facts: [], completed: [], turns: [], objective: '', focusedIds: [], userProvided: [], retrieval: new ConversationRetrieval() }
    states.set(key, state)
  }
  for (const output of state.outputs.values()) if (output.status === 'pending' && output.expiresAt && output.expiresAt <= now) output.status = 'stale'
  for (const operation of state.operations.values()) if (operation.status === 'pending' && operation.expiresAt <= now) operation.status = 'cancelled'
  state.touched = now
  return state
}
export function rememberOutput(state: AgentState, output: StructuredOutput): StructuredOutput {
  if (state.outputs.size >= 160) {
    const completed = [...state.outputs].find(([, item]) => item.status !== 'pending')
    if (completed) state.outputs.delete(completed[0]); else throw new AssistantError('Resolve pending interactions before requesting more.', 'STATE_LIMIT')
  }
  const saved = { ...output, id: randomUUID(), sessionId: state.sessionId, expiresAt: ['selection', 'input', 'confirmation'].includes(output.type) ? Date.now() + 30 * 60_000 : undefined }
  state.outputs.set(saved.id, saved)
  return saved
}
export function acceptInteraction(state: AgentState, interaction: AgentInteraction): StructuredOutput {
  const output = state.outputs.get(interaction.id)
  if (output?.expiresAt && output.expiresAt < Date.now()) output.status = 'stale'
  if (interaction.sessionId !== state.sessionId || !output || output.sessionId !== state.sessionId || output.status !== 'pending') throw new AssistantError('This interaction is stale or already submitted. Request a fresh choice or proposal.', 'STALE_INTERACTION')
  if (interaction.action === 'submit') {
    if (output.type === 'selection') {
      const selected = interaction.values.selected
      const values = Array.isArray(selected) ? selected : selected ? [selected] : []
      if (Object.keys(interaction.values).some((key) => key !== 'selected') || !values.length || !output.multiple && values.length !== 1 || new Set(values).size !== values.length || values.some((value) => !output.options.some((option) => option.value === value))) throw new AssistantError('Choose valid options from this interaction.', 'INVALID_SELECTION')
    } else if (output.type === 'input') {
      if (Object.keys(interaction.values).some((key) => !output.fields.some((field) => field.key === key))) throw new AssistantError('Unknown input field.', 'INVALID_INPUT')
      for (const field of output.fields) {
        const value = interaction.values[field.key]
        if (typeof value !== 'string' && value !== undefined || field.required && !value) throw new AssistantError(`Enter ${field.label}.`, 'INVALID_INPUT')
        if (typeof value === 'string' && value && (field.kind === 'number' && !Number.isFinite(Number(value)) || field.kind === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) || field.kind === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value) || field.kind === 'datetime-local' && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))) throw new AssistantError(`Invalid ${field.label}.`, 'INVALID_INPUT')
      }
    } else throw new AssistantError('This component does not accept selections.', 'INVALID_INTERACTION')
    output.status = 'submitted'
    output.submittedValues = structuredClone(interaction.values)
    const selected = interaction.values.selected
    const chosen = output.type === 'selection' ? output.options.filter((option) => Array.isArray(selected) ? selected.includes(option.value) : selected === option.value) : []
    const labels = output.type === 'input' ? output.fields.filter((field) => interaction.values[field.key]).map((field) => `${field.label}: ${interaction.values[field.key]}`) : chosen.map((option) => option.label)
    const fact = { interactionId: output.id, title: output.title, values: structuredClone(interaction.values), labels, entityIds: chosen.flatMap((option) => option.entityId ? [option.entityId] : []) }
    state.facts.push(fact)
    state.retrieval.add('decision', JSON.stringify(fact))
  } else if (output.type !== 'confirmation') throw new AssistantError('Only an exact proposal can be confirmed or cancelled.', 'INVALID_INTERACTION')
  log('info', 'assistant.interactions', 'accepted', { conversationId: state.conversationId, interactionId: output.id, action: interaction.action, values: interaction.values })
  return output
}
export function stateContext(state: AgentState) {
  return { sessionId: state.sessionId, conversationId: state.conversationId, eventId: state.eventId, assumedUnavailableIds: state.assumedUnavailableIds ?? [], objective: state.objective, focusedIds: state.focusedIds, userProvidedInformation: state.userProvided, reservedNewEventId: state.newEventId, selectionsAndInputs: state.facts, completedChanges: state.completed, unresolvedResponsibilities: state.completed.flatMap((operation) => operation.warnings), pendingProposals: [...state.operations.values()].filter((op) => op.status === 'pending').map(({ id, eventId, summary, warnings, expiresAt }) => ({ id, eventId, summary, warnings, expiresAt })), pendingDecisions: [...state.outputs.values()].filter((output) => output.status === 'pending' && ['input', 'selection'].includes(output.type)), recentInteractions: [...state.outputs.values()].slice(-4).map((output) => ({ type: output.type, id: output.id, status: output.status, title: output.title })) }
}
