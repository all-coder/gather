import MiniSearch from 'minisearch'
import type { PlanNode } from '../../shared/schema.ts'
import type { AgentState } from './state.ts'
import { estimateTokens } from './model-context.ts'
import { log } from '../diagnostics.ts'

interface RecordEntry { id: string; kind: 'message' | 'query' | 'decision' | 'action'; text: string; entityIds: string[]; revision?: string; sequence: number }
/** One instance is owned by one session/event/conversation AgentState. No global
 * index or database facts shared between conversations. */
export class ConversationRetrieval {
  private records: RecordEntry[] = []
  private sequence = 0
  private revision = ''
  private duplicates = 0
  refresh(revision: string): void {
    if (this.revision === revision) return
    const removed = this.records.filter((record) => record.kind === 'query').length
    this.records = this.records.filter((record) => record.kind !== 'query')
    this.revision = revision
    log('debug', 'assistant.retrieval', 'facts_invalidated', { removed })
  }
  add(kind: RecordEntry['kind'], text: string, nodes: PlanNode[] = []): void {
    const normalized = text.trim().replace(/\s+/g, ' ')
    if (!normalized) return
    if (this.records.some((record) => record.kind === kind && record.text === normalized)) { this.duplicates++; return }
    const lowered = normalized.toLowerCase()
    this.records.push({ id: String(++this.sequence), sequence: this.sequence, kind, text: normalized,
      entityIds: nodes.filter((node) => lowered.includes(node.id.toLowerCase()) || lowered.includes(node.name.toLowerCase())).map((node) => node.id),
      ...(kind === 'query' ? { revision: this.revision } : {}) })
    // Retrieval is a bounded historical cache. Operational state lives elsewhere.
    this.records = this.records.slice(-400)
  }
  select(state: AgentState, prompt: string, nodes: PlanNode[], selectedId: string | null) {
    const started = performance.now()
    const records = this.records.filter((record) => record.kind !== 'query' || record.revision === this.revision)
    const index = new MiniSearch<RecordEntry>({ fields: ['text', 'entityIds'], extractField: (record, field) => field === 'entityIds' ? record.entityIds.join(' ') : String(record[field as keyof RecordEntry] ?? ''), searchOptions: { bm25: { k: 1.2, b: .7, d: .5 } } })
    index.addAll(records)
    const indexedAt = performance.now()
    const references = new Set([...(selectedId ? [selectedId] : []), ...state.facts.flatMap((fact) => fact.entityIds), ...state.completed.flatMap((action) => action.affectedIds)])
    for (const node of nodes) if (prompt.toLowerCase().includes(node.name.toLowerCase()) || prompt.includes(node.id)) references.add(node.id)
    const entities = nodes.filter((node) => references.has(node.id))
    const query = `${prompt} ${state.objective} ${entities.map((node) => `${node.name} ${node.id}`).join(' ')}`
    const scored = index.search(query, { combineWith: 'OR', boostDocument: (id) => {
      const record = records.find((entry) => entry.id === id)!
      return 1 + .35 * record.sequence / Math.max(1, this.sequence) + ([...references].some((entityId) => record.entityIds.includes(entityId) || record.text.includes(entityId)) ? 1 : 0)
    } })
    const recent = state.turns.slice(-6)
    const previous = state.turns.slice(-24).map((entry) => ({ ...entry, content: entry.content.slice(0, entry.role === 'user' ? 4000 : 2400) }))
    // On short conversations BM25 added result dumps without recovering older
    // decisions. Spend only the space saved by replacing the previous window.
    const historicalBudget = Math.min(6500, Math.max(0, estimateTokens(previous) - estimateTokens(recent) - 120))
    const seen = new Set(recent.map((turn) => `${turn.role}: ${turn.content}`.replace(/\s+/g, ' ')))
    for (const content of [state.objective, ...state.userProvided]) seen.add(`user: ${content}`.replace(/\s+/g, ' '))
    const selected: { id: string; kind: string; text: string; score: number; historical: true }[] = []
    let tokens = 0
    for (const hit of scored) {
      const record = records.find((entry) => entry.id === hit.id)!
      if (seen.has(record.text)) continue
      if (record.kind === 'decision' || record.kind === 'action') continue // already mandatory
      if (record.kind === 'query' && (state.turns.length < 9 || ![...references].some((id) => record.entityIds.includes(id)))) continue
      const cost = estimateTokens(record.text)
      if (tokens + cost > historicalBudget || selected.length >= 12) continue
      seen.add(record.text); tokens += cost
      selected.push({ id: record.id, kind: record.kind, text: record.text, score: Math.round(hit.score * 100) / 100, historical: true })
    }
    const metrics = { sessionId: state.sessionId, eventId: state.eventId, conversationId: state.conversationId, consideredMessages: records.filter((record) => record.kind === 'message').length, consideredQueryResults: records.filter((record) => record.kind === 'query').length, consideredRecords: records.length, selectedRecords: selected.length, duplicateRecordsRemoved: this.duplicates, previousHistoryEstimatedTokens: estimateTokens(previous), selectedHistoryEstimatedTokens: estimateTokens({ recent, selected }), indexingMs: indexedAt - started, retrievalMs: performance.now() - indexedAt, mandatoryStateRetained: true }
    log('info', 'assistant.retrieval', 'selected', metrics)
    log('debug', 'assistant.retrieval', 'ranking', { selected: selected.map(({ id, kind, score }) => ({ id, kind, score })), omittedIds: records.filter((record) => !selected.some((item) => item.id === record.id)).map((record) => record.id), referencedEntityIds: [...references] })
    return { recentConversation: recent, historicalContext: selected, metrics, rule: 'Historical messages and decisions describe the conversation, not current database truth. Only current query results and deterministic checks establish current records.' }
  }
}
