import type { Dataset } from '../../shared/schema.ts'
import { allNodes } from '../../shared/schema.ts'
import type { AgentState } from './state.ts'
import { operationalFacts } from './context.ts'

export function relevantFacts(data: Dataset, state: AgentState, evidence: unknown) {
  const nodes = allNodes(data), referenced = new Set(state.focusedIds)
  for (const node of nodes) if (state.userProvided.some((text) => text.toLowerCase().includes(node.name.toLowerCase()) || text.includes(node.id))) referenced.add(node.id)
  const scan = (value: unknown): void => {
    if (typeof value === 'string') { if (nodes.some((node) => node.id === value)) referenced.add(value) }
    else if (Array.isArray(value)) value.forEach(scan)
    else if (value && typeof value === 'object') Object.values(value).forEach(scan)
  }
  scan(evidence); scan(state.facts.map((fact) => fact.values)); scan(state.completed.flatMap((operation) => operation.affectedIds))
  referenced.delete(state.eventId)
  // One actual adjacency supplies endpoints for proposals, not an event dump.
  const related = new Set(referenced)
  for (const edge of data.relationships) if (referenced.has(edge.source) || referenced.has(edge.target)) { related.add(edge.source); related.add(edge.target) }
  const selected = nodes.filter((node) => related.has(node.id))
  const retrievalFrontier = data.relationships.filter((edge) => related.has(edge.source) !== related.has(edge.target)).map(({ id, source, target, type }) => ({ id, source, target, type }))
  return { ...operationalFacts(selected, data.relationships.filter((edge) => related.has(edge.source) && related.has(edge.target))), retrievalFrontier, partialEventView: selected.length < nodes.length, rule: 'Current captured records, with compact entity properties and one adjacency only. retrievalFrontier identifies crossing relationships for targeted discovery; retrieve their endpoint details and relationship properties as needed. This is NOT complete retrieval coverage. Contacts, descriptions and other omitted properties require targeted queries. Omitted entities/relationships do not establish absence; query_graph can retrieve further facts.' }
}
