import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import type { Connection, Database, ParamValue } from '@relate/relate'
import type { PlanNode, Relationship } from '../../shared/schema.ts'
import { relationshipTypes } from '../../shared/schema.ts'
import { DATASET, MODEL } from '../../../data/seed.ts'
import { AssistantError } from './types.ts'
import { log } from '../diagnostics.ts'

const loadNative = createRequire(import.meta.url)
const properties = (record: PlanNode | Relationship): Record<string, ParamValue> => ({
  ...Object.fromEntries(Object.entries(record).filter(([, value]) => value === null || ['string', 'number', 'boolean'].includes(typeof value))),
  ...('availabilitySlots' in record && record.availabilitySlots ? { availabilitySlotsJson: JSON.stringify(record.availabilitySlots) } : {}),
  dataset: DATASET, model: MODEL, payload: JSON.stringify(record)
})

/** Only trusted materialization code sees this disposable projection's writer.
 * It is closed before a native read-only handle sees any generated statement.
 * No operational store is written or checkpointed by this module.
 */
export function createEventReader(nodes: PlanNode[], edges: Relationship[], writable = false): { connection: Connection; close: () => void } {
  const { Database: NativeDatabase } = loadNative('@relate/relate') as typeof import('@relate/relate')
  const directory = mkdtempSync(join(tmpdir(), 'gather-assistant-'))
  const path = join(directory, 'event')
  let writer: Database | undefined
  let materializer: Connection | undefined
  let reader: Database | undefined
  let connection: Connection | undefined
  const close = (): void => {
    try { connection?.close() } finally {
      try { reader?.close() } finally {
        try { materializer?.close() } finally {
          try { writer?.close() } finally { rmSync(directory, { recursive: true, force: true }) }
        }
      }
    }
  }
  try {
    const eventId = nodes.find((node) => node.kind === 'Event')?.id
    const ids = new Set(nodes.map((node) => node.id))
    if ((!eventId && !(writable && !nodes.length && !edges.length)) || nodes.some((node) => node.eventId !== eventId) || edges.some((edge) => edge.eventId !== eventId || !ids.has(edge.source) || !ids.has(edge.target) || !relationshipTypes.includes(edge.type))) throw new AssistantError('The event projection contains inconsistent scope or endpoints.', 'EVENT_SCOPE')
    writer = NativeDatabase.open(path)
    materializer = writer.connect()
    materializer.setStatementTimeout(5000)
    materializer.begin()
    for (const node of nodes) materializer.query(`CREATE (n:GatherPlan:${node.kind}) SET n = $properties`, {
      properties: properties(node)
    }).consume()
    for (const edge of edges) materializer.query(`MATCH (a:GatherPlan {id:$source}), (b:GatherPlan {id:$target}) CREATE (a)-[r:${edge.type}]->(b) SET r = $properties`, {
      source: edge.source, target: edge.target,
      properties: properties(edge)
    }).consume()
    materializer.commit()
    if (writable) return { connection: materializer, close }
    materializer.close(); materializer = undefined
    writer.close(); writer = undefined
    reader = NativeDatabase.open(path, { readOnly: true })
    connection = reader.connect()
    connection.setStatementTimeout(5000)
    log('info', 'assistant.store', 'read_only_event_ready', { eventId, nodes: nodes.length, relationships: edges.length, statementTimeoutMs: 5000 })
    return { connection, close }
  } catch (error) { close(); throw error }
}

export function classifyRead(connection: Connection, cypher: string, parameters: Record<string, ParamValue>): void {
  const classified = connection.classify(cypher, parameters).consume()
  log('debug', 'assistant.cypher', 'native_validation', { cypher, queryType: classified.queryType, namespace: classified.namespace, notifications: classified.notifications, plan: classified.plan })
  if (classified.queryType !== 'r' || classified.namespace !== 'neo4j' || !classified.plan) throw new AssistantError('Only information retrieval in the event graph is allowed.', 'QUERY_READ_ONLY')
  const unknown = classified.notifications.filter((notice) => notice.category === 'UNRECOGNIZED')
  if (unknown.length) throw new AssistantError(`Native schema diagnostic: ${unknown.map((notice) => notice.description).join(' ')} Use the exact labels, relationship types and native properties in the supplied event-view schema.`, 'QUERY_SCHEMA')
  // Reject native operators that access external data or administration.
  // Ordinary CALL { ... } subqueries remain available.
  const check = (node: NonNullable<typeof classified.plan>['root']): void => {
    if (/procedure|loadcsv|loadjson|loadparquet|administration|database|namespace/i.test(node.operator)) throw new AssistantError('External data, procedures and administration are unavailable in event queries.', 'QUERY_EXTERNAL')
    node.children.forEach(check)
  }
  check(classified.plan.root)
}
