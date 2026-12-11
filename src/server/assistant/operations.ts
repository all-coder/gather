import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Connection, ParamValue, NodeValue, RelationshipValue } from '@relate/relate'
import { allNodes, eventSchema, nodeSchema, relationshipSchema, type Dataset, type PlanNode } from '../../shared/schema.ts'
import type { GraphUpdate } from '../../shared/agent.ts'
import { DATASET, MODEL, validateDataset } from '../../../data/seed.ts'
import { AssistantError } from './types.ts'
import { createEventReader } from './store.ts'
import { availability, overlaps, period } from './analysis.ts'
import { log } from '../diagnostics.ts'

export const mutationQuerySchema = z.object({ purpose: z.string().min(1).max(240), cypher: z.string().min(1).max(12000), parameters: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/), z.json()).default({}) }).strict()
export type MutationQuery = z.infer<typeof mutationQuerySchema>
export function fingerprint(value: unknown): string {
  const stable = (item: unknown): unknown => Array.isArray(item) ? item.map(stable) : item && typeof item === 'object' ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, val]) => [key, stable(val)])) : item
  return createHash('sha256').update(JSON.stringify(stable(value))).digest('hex')
}
export function eventState(data: Dataset, eventId: string): Dataset {
  return { events: data.events.filter((n) => n.id === eventId).sort((a,b) => a.id.localeCompare(b.id)), nodes: data.nodes.filter((n) => n.eventId === eventId).sort((a,b) => a.id.localeCompare(b.id)), relationships: data.relationships.filter((r) => r.eventId === eventId).sort((a,b) => a.id.localeCompare(b.id)) }
}
export function changes(before: Dataset, after: Dataset) {
  const compare = <T extends { id: string }>(old: T[], next: T[]) => ({
    created: next.filter((n) => !old.some((o) => o.id === n.id)),
    updated: next.filter((n) => old.some((o) => o.id === n.id && fingerprint(o) !== fingerprint(n))),
    removed: old.filter((n) => !next.some((o) => o.id === n.id))
  })
  return { nodes: compare(allNodes(before), allNodes(after)), relationships: compare(before.relationships, after.relationships) }
}
export type ChangeSet = ReturnType<typeof changes>
const concise = (text: string): string => text.length > 1850 ? `${text.slice(0,1700)}… (full values are in the proposed query parameters)` : text
export function changeSummary(diff: ChangeSet, before: Dataset, after: Dataset): string[] {
  const names = new Map([...allNodes(before), ...allNodes(after)].map((n) => [n.id, n.name]))
  return [
    ...diff.nodes.created.map((n) => { const record = n as PlanNode & Partial<Dataset['events'][number]>; return concise(`Create ${n.kind}: ${n.name}; ${JSON.stringify({ status: n.status, role: n.role, personType: n.personType, email: n.email, phone: n.phone, services: n.services, startDate: record.startDate, endDate: record.endDate, startAt: n.startAt, endAt: n.endAt, attendeeTarget: record.attendeeTarget, availabilitySlots: n.availabilitySlots, responsibilities: n.responsibilities })}`) }),
    ...diff.nodes.updated.map((n) => { const old = allNodes(before).find((o) => o.id === n.id)!; const fields = [...new Set([...Object.keys(old), ...Object.keys(n)])].filter((key) => key !== 'revision' && fingerprint(old[key as keyof PlanNode] ?? null) !== fingerprint(n[key as keyof PlanNode] ?? null)); return concise(`Update ${n.name}: ${fields.map((key) => `${key}: ${JSON.stringify(old[key as keyof PlanNode] ?? null)} → ${JSON.stringify(n[key as keyof PlanNode] ?? null)}`).join('; ')}`) }),
    ...diff.nodes.removed.map((n) => `Remove ${n.kind}: ${n.name}`),
    ...diff.relationships.created.map((r) => concise(`Link ${names.get(r.source)} → ${r.type} → ${names.get(r.target)}${r.startAt ? ` (${r.startAt}–${r.endAt})` : ''}${r.responsibility ? `; ${r.responsibility}` : ''}`)),
    ...diff.relationships.updated.map((r) => concise(`Update relationship ${names.get(r.source)} → ${r.type} → ${names.get(r.target)}: ${JSON.stringify(r)}`)),
    ...diff.relationships.removed.map((r) => `Unlink ${names.get(r.source)} → ${r.type} → ${names.get(r.target)}`)
  ]
}

export function classifyMutation(connection: Connection, query: MutationQuery): void {
  const result = connection.classify(query.cypher, query.parameters as Record<string, ParamValue>).consume()
  if (!['w', 'rw'].includes(result.queryType) || result.namespace !== 'neo4j' || !result.plan) throw new AssistantError('A proposal must contain graph data mutations only.', 'MUTATION_PERMISSION')
  const inspect = (plan: NonNullable<typeof result.plan>['root']): void => {
    if (/procedure|loadcsv|loadjson|loadparquet|administration|database|namespace|(?:create|drop|alter)(?:index|constraint)/i.test(plan.operator)) throw new AssistantError('External access and schema administration are unavailable to mutation tools.', 'MUTATION_PERMISSION')
    plan.children.forEach(inspect)
  }
  inspect(result.plan.root)
}
function decodeNode(value: NodeValue): PlanNode {
  const { dataset, model, payload, availabilitySlotsJson, ...fields } = value.properties
  if (dataset !== DATASET || model !== MODEL || !value.labels.includes('GatherPlan') || value.labels.some((label) => !['GatherPlan', fields.kind].includes(label))) throw new AssistantError(`Invalid node scope/labels for ${String(fields.id)}. Every new node requires dataset,model,kind,eventId. MATCH existing nodes before CREATE relationships; unbound CREATE endpoints are duplicate new nodes.`, 'EVENT_SCOPE')
  let slots: unknown
  if (typeof availabilitySlotsJson === 'string') slots = JSON.parse(availabilitySlotsJson)
  else if (typeof payload === 'string') slots = (JSON.parse(payload) as PlanNode).availabilitySlots
  const input = { ...fields, ...(slots ? { availabilitySlots: slots } : {}) }
  return fields.kind === 'Event' ? eventSchema.strict().parse(input) : nodeSchema.strict().parse(input)
}

/** Generated native writes execute only in the bounded event projection.
 * The verified diff is the storage adapter's entire commit authority.
 */
export function previewChanges(before: Dataset, eventId: string, queries: MutationQuery[], newEventId?: string): { after: Dataset; diff: ChangeSet; warnings: string[]; summary: string[] } {
  const targetId = newEventId ?? eventId
  const initial = newEventId ? { events: [], nodes: [], relationships: [] } : eventState(before, eventId)
  const view = createEventReader(allNodes(initial), initial.relationships, true)
  try {
    view.connection.begin()
    for (const query of queries) {
      classifyMutation(view.connection, query)
      view.connection.query(query.cypher, query.parameters as Record<string, ParamValue>).consume()
    }
    const nativeNodes = view.connection.query('MATCH (n) RETURN n LIMIT 301').rows.map((row) => row.n as NodeValue)
    const identities = new Set<string>()
    for (const node of nativeNodes) {
      const id = String(node.properties.id)
      if (identities.has(id)) throw new AssistantError(`Proposal created duplicate node ID ${id}. Each Cypher statement has a fresh variable scope. MATCH BOTH existing endpoints in EACH statement before CREATE of a relationship; an endpoint written as (a:GatherPlan {id:$id}) inside CREATE introduces another node, even if an earlier statement created it.`, 'DUPLICATE_ENTITY')
      identities.add(id)
    }
    const nodes = nativeNodes.map(decodeNode)
    const edges = view.connection.query('MATCH (a)-[r]->(b) RETURN a.id AS source, b.id AS target, r LIMIT 1201').rows.map((row) => {
      const r = row.r as RelationshipValue
      const { dataset, model, payload: _payload, ...props } = r.properties
      if (dataset !== DATASET || model !== MODEL || props.source !== row.source || props.target !== row.target || props.type !== r.type) throw new AssistantError('Relationship identity, scope or endpoints disagree.', 'EVENT_SCOPE')
      const parsed = relationshipSchema.strict().safeParse(props)
      if (!parsed.success) throw new AssistantError(`Relationship ${String(props.id)} (${r.type}) is invalid: ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}. Each relationship requires id,eventId,source,target,type,label,dataset,model on the native edge.`, 'RELATIONSHIP_SCHEMA')
      return parsed.data
    })
    if (nodes.length > 300 || edges.length > 1200 || nodes.some((n) => n.eventId !== targetId) || edges.some((r) => r.eventId !== targetId)) throw new AssistantError('Mutation exceeds the event boundary or execution limits.', 'EVENT_SCOPE')
    const after = validateDataset({ events: nodes.filter((n) => n.kind === 'Event'), nodes: nodes.filter((n) => n.kind !== 'Event'), relationships: edges })
    if (after.events.length !== 1 || after.events[0].id !== targetId) throw new AssistantError('An event operation must retain exactly one event root.', 'EVENT_SCOPE')
    if (newEventId && (!after.events[0].startAt || !after.events[0].endAt)) throw new AssistantError('New events require explicit startAt/endAt operating hours as well as event dates.', 'MISSING_OPERATING_HOURS')
    for (const n of allNodes(after)) {
      const old = allNodes(initial).find((o) => o.id === n.id)
      if (old && (n.kind !== old.kind || n.eventId !== old.eventId)) throw new AssistantError('Entity kind and event identity are immutable.', 'EVENT_SCOPE')
      n.revision = old ? old.revision + (fingerprint({ ...old, revision: 0 }) !== fingerprint({ ...n, revision: 0 }) ? 1 : 0) : 0
    }
    const diff = changes(initial, after)
    if (!Object.values(diff).some((set) => set.created.length + set.updated.length + set.removed.length)) throw new AssistantError('The proposal would make no changes.', 'NO_CHANGES')
    if (Object.values(diff).reduce((sum, set) => sum + set.created.length + set.updated.length + set.removed.length, 0) > 80) throw new AssistantError('Split this operation into smaller approved changes (maximum 80 changed records).', 'MUTATION_LIMIT')
    // Duplicate names of the same kind in one event require explicit resolution.
    const names = new Set<string>()
    for (const n of allNodes(after)) { const key = `${n.kind}:${n.name.toLowerCase().trim()}`; if (names.has(key)) throw new AssistantError(`Duplicate ${n.kind} name: ${n.name}`, 'DUPLICATE_ENTITY'); names.add(key) }
    const warnings = validateOperationalChanges(initial, after, diff)
    view.connection.rollback()
    log('info', 'assistant.operations', 'preview_validated', { eventId: targetId, counts: Object.fromEntries(Object.entries(diff).map(([key, val]) => [key, { created: val.created.length, updated: val.updated.length, removed: val.removed.length }])), warnings })
    return { after, diff, warnings, summary: changeSummary(diff, initial, after) }
  } finally { view.close() }
}

export function validateOperationalChanges(before: Dataset, after: Dataset, diff: ChangeSet): string[] {
  const warnings: string[] = []
  const nodes = new Map(allNodes(after).map((n) => [n.id, n]))
  const changedNodes = new Set([...diff.nodes.created, ...diff.nodes.updated].map((n) => n.id))
  const changedEdges = new Set([...diff.relationships.created, ...diff.relationships.updated].map((r) => r.id))
  const assignments = after.relationships.filter((r) => ['MANAGES', 'ASSIGNED_TO', 'PERFORMS', 'SERVES'].includes(r.type) && ['Person', 'Vendor'].includes(nodes.get(r.source)?.kind ?? ''))
  const previousNodes = new Map(allNodes(before).map((n) => [n.id, n]))
  for (const removed of diff.relationships.removed.filter((r) => ['MANAGES', 'ASSIGNED_TO', 'PERFORMS', 'SERVES'].includes(r.type))) {
    const target = nodes.get(removed.target), oldTarget = previousNodes.get(removed.target)
    if (!target || !oldTarget) continue
    const lost = period(oldTarget, removed)
    const retained = assignments.filter((r) => r.type === removed.type && r.target === removed.target)
    if (!retained.length || lost && !retained.some((r) => { const slot = period(target, r); return slot && slot.startAt <= lost.startAt && slot.endAt >= lost.endAt })) warnings.push(`${target.name}: removed ${removed.type} duty has no complete recorded replacement coverage; responsibility or timing remains unresolved.`)
  }
  for (const edge of assignments) {
    if (!changedEdges.has(edge.id) && !changedNodes.has(edge.source) && !changedNodes.has(edge.target)) continue
    const source = nodes.get(edge.source)!, target = nodes.get(edge.target)!
    const slot = period(target, edge)
    if (!slot) { warnings.push(`${source.name} → ${target.name}: duty has no complete time interval; conflict-free availability is unknown.`); continue }
    const state = availability(source, slot)
    if (state === 'unavailable') throw new AssistantError(`${source.name} is explicitly unavailable for ${target.name}.`, 'AVAILABILITY_CONFLICT')
    if (state === 'unknown') warnings.push(`${source.name} → ${target.name}: availability is unknown for ${slot.startAt}–${slot.endAt}.`)
    const conflict = assignments.find((other) => other.source === edge.source && other.target !== edge.target && period(nodes.get(other.target)!, other) && overlaps(slot, period(nodes.get(other.target)!, other)!))
    if (conflict) throw new AssistantError(`${source.name} has an overlapping commitment: ${target.name} / ${nodes.get(conflict.target)?.name}. Resolve it before proposing.`, 'SCHEDULE_CONFLICT')
    if (assignments.some((other) => other.source === edge.source && other.target !== edge.target && !period(nodes.get(other.target)!, other))) warnings.push(`${source.name}: other untimed duties leave full availability unknown.`)
  }
  for (const edge of after.relationships.filter((r) => r.type === 'DEPENDS_ON')) {
    if (!changedEdges.has(edge.id) && !changedNodes.has(edge.source) && !changedNodes.has(edge.target)) continue
    const source = nodes.get(edge.source)!, prerequisite = nodes.get(edge.target)!
    if (source.startAt && prerequisite.endAt && source.startAt < prerequisite.endAt) throw new AssistantError(`${source.name} starts before prerequisite ${prerequisite.name} ends.`, 'DEPENDENCY_CONFLICT')
    if (!source.startAt || !prerequisite.endAt) warnings.push(`Dependency timing is incomplete: ${source.name} / ${prerequisite.name}.`)
  }
  for (const activity of after.nodes.filter((n) => n.kind === 'Activity' && changedNodes.has(n.id))) {
    const event = after.events[0]
    if ((event.startAt && activity.startAt! < event.startAt) || (event.endAt && activity.endAt! > event.endAt)) throw new AssistantError(`${activity.name} is outside event operating hours.`, 'SCHEDULE_CONFLICT')
    // Timed duties must move deliberately, rather than silently keeping old times.
    if (before.nodes.some((n) => n.id === activity.id && (n.startAt !== activity.startAt || n.endAt !== activity.endAt))) for (const edge of assignments.filter((r) => r.target === activity.id && r.startAt && r.endAt)) {
      if (!changedEdges.has(edge.id)) throw new AssistantError(`Rescheduling ${activity.name} requires reviewing its explicit assignment interval ${edge.id}.`, 'STALE_ASSIGNMENT_TIME')
    }
  }
  const required = after.relationships.filter((r) => r.type === 'REQUIRES')
  for (const edge of required) {
    if (!changedNodes.has(edge.source) && !changedNodes.has(edge.target) && !changedEdges.has(edge.id)) continue
    const target = nodes.get(edge.source)!, resource = nodes.get(edge.target)!
    const slot = period(target), state = availability(resource, slot)
    if (state === 'unavailable') throw new AssistantError(`${resource.name} is explicitly unavailable for ${target.name}.`, 'RESOURCE_CONFLICT')
    if (state === 'unknown') warnings.push(`${resource.name} → ${target.name}: resource availability or allocation timing is unknown.`)
  }
  for (const edge of after.relationships.filter((r) => r.type === 'DEPENDS_ON' && changedEdges.has(r.id))) {
    const seen = new Set<string>(), remaining = [edge.target]
    while (remaining.length) {
      const id = remaining.pop()!
      if (id === edge.source) throw new AssistantError('The proposed dependencies form a cycle.', 'DEPENDENCY_CYCLE')
      if (seen.has(id)) continue
      seen.add(id)
      remaining.push(...after.relationships.filter((r) => r.type === 'DEPENDS_ON' && r.source === id).map((r) => r.target))
    }
  }
  for (const first of required) for (const second of required) {
    if (first.id >= second.id || first.target !== second.target || first.source === second.source || ![first.source, second.source, first.target].some((id) => changedNodes.has(id)) && !changedEdges.has(first.id) && !changedEdges.has(second.id)) continue
    const a = nodes.get(first.source)!, b = nodes.get(second.source)!, resource = nodes.get(first.target)!
    const sa = period(a), sb = period(b)
    if (sa && sb && overlaps(sa, sb)) throw new AssistantError(`Shared resource ${resource.name} overlaps between ${a.name} and ${b.name}; resource capacity must be resolved first.`, 'RESOURCE_CONFLICT')
  }
  return [...new Set(warnings)].slice(0, 80)
}

export function graphUpdate(diff: ChangeSet, eventId: string, sessionId: string, operationId: string): GraphUpdate {
  const affectedNodeIds = [...new Set([...diff.nodes.created, ...diff.nodes.updated, ...diff.nodes.removed].map((n) => n.id).concat([...diff.relationships.created, ...diff.relationships.updated, ...diff.relationships.removed].flatMap((r) => [r.source, r.target])))]
  return { type: 'graph_updated', eventId, sessionId, operationId, affectedNodeIds, createdNodeIds: diff.nodes.created.map((n) => n.id), updatedNodeIds: diff.nodes.updated.map((n) => n.id), removedNodeIds: diff.nodes.removed.map((n) => n.id), createdRelationshipIds: diff.relationships.created.map((r) => r.id), updatedRelationshipIds: diff.relationships.updated.map((r) => r.id), removedRelationshipIds: diff.relationships.removed.map((r) => r.id), focusNodeId: diff.nodes.created.find((n) => n.kind !== 'Event')?.id ?? diff.nodes.updated[0]?.id ?? diff.relationships.created[0]?.target ?? eventId }
}

