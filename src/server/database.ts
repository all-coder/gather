import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import type { Database, Connection } from '@relate/relate'
import { loadSeedData, seedDatabase, validateDataset } from '../../data/seed.ts'
import { allNodes, eventSchema, nodeSchema, relationshipSchema, type CreateEventInput, type Dataset, type EventRecord, type GraphView, type NodeContext, type PatchNodeInput, type PlanNode, type Relationship, type Snapshot } from '../shared/schema.ts'
import { queries, QuerySession } from './queries.ts'
import { defaultConnection, hierarchyParentIds } from '../shared/graphPolicy.ts'
import type { AssistantQuery } from '../shared/assistant.ts'
import { validateReadQuery } from './assistant/cypher.ts'
import { assistantResult, inferenceValue } from './assistant/context.ts'
import { AssistantError, type GeneratedQuery } from './assistant/types.ts'
import { DATASET, MODEL } from '../../data/seed.ts'
import type { ParamValue } from '@relate/relate'
import { log, registerDiagnosticNames } from './diagnostics.ts'
import { classifyRead } from './assistant/store.ts'
import { changes, eventState, fingerprint, type ChangeSet } from './assistant/operations.ts'

const loadNative = createRequire(import.meta.url)
export class DatabaseUnavailableError extends Error {}
export class EventNotFoundError extends Error {}
export class RecordNotFoundError extends Error {}
export class ConflictError extends Error {}
export class ValidationError extends Error {}
export class CommittedVerificationError extends Error {}
function payload(row: Record<string, unknown>): unknown {
  if (typeof row.payload !== 'string') throw new Error('Invalid stored payload')
  return JSON.parse(row.payload)
}

export class GatherDatabase {
  readonly sessionId = randomUUID()
  private database: Database | undefined
  private connection: Connection | undefined
  private attempted = false
  private readonly path: string
  constructor(path: string) { this.path = path }
  initialize(options: { seed?: boolean } = {}): void {
    if (this.connection) return
    if (this.attempted) throw new DatabaseUnavailableError('RelateDB initialization previously failed')
    this.attempted = true
    log('info', 'database', 'initialization_started', { path: this.path, seed: !!options.seed })
    try {
      const { Database: NativeDatabase } = loadNative('@relate/relate') as typeof import('@relate/relate')
      if (!options.seed && (!existsSync(this.path) || !readdirSync(this.path).length)) throw new Error('The configured database directory is absent or empty. Restore the existing store before starting Gather.')
      if (options.seed) mkdirSync(dirname(this.path), { recursive: true })
      this.database = NativeDatabase.open(this.path)
      this.connection = this.database.connect()
      if (options.seed) {
        seedDatabase(this.connection, loadSeedData())
        this.database.checkpoint()
      }
      log('info', 'database', 'initialized', { path: this.path })
    } catch (error) {
      log('error', 'database', 'initialization_failed', { error })
      try { this.close() } catch (closeError) { log('error', 'database', 'cleanup_failed', { error: closeError }) }
      throw new DatabaseUnavailableError('RelateDB could not initialize', { cause: error })
    }
  }
  private session(): QuerySession {
    this.initialize()
    if (!this.connection) throw new DatabaseUnavailableError('Database connection is unavailable')
    return new QuerySession(this.connection)
  }
  private assistantRead(purpose: string, cypher: string, parameters: Record<string, ParamValue>, limit: number, reader?: Connection): { rows: Record<string, unknown>[]; trace: AssistantQuery } {
    this.initialize()
    const connection = reader ?? this.database?.connect()
    if (!connection) throw new DatabaseUnavailableError('Database connection is unavailable')
    try {
      connection.setStatementTimeout(5000)
      log('debug', 'assistant.database', 'query_validation_started', { purpose, cypher, parameters })
      try { classifyRead(connection, cypher, parameters) }
      catch (error) {
        log('error', 'assistant.database', 'explain_rejected', { purpose, cypher, parameters, error })
        throw new AssistantError('RelateDB rejected the query during native validation; it was not executed. Correct the query using the schema and native diagnostic.', 'QUERY_EXPLAIN', { cause: error })
      }
      const start = performance.now()
      let rows: Record<string, unknown>[]
      try {
        const result = connection.query(cypher, parameters)
        rows = result.rows
        result.consume()
      } catch (error) {
        log('error', 'assistant.database', 'query_failed', { purpose, cypher, parameters, error, durationMs: performance.now() - start })
        throw new AssistantError('RelateDB could not execute the read. See server diagnostics; this does not establish that information is missing.', 'QUERY_EXECUTION', { cause: error })
      }
      const durationMs = performance.now() - start
      const limited = reader ? rows.length > limit : rows.length >= limit
      if (reader) rows = rows.slice(0, limit)
      registerDiagnosticNames(rows)
      log('info', 'assistant.database', 'query_completed', { purpose, rowCount: rows.length, durationMs, limitReached: limited })
      log('debug', 'assistant.database', 'query_results', { cypher, parameters, rows })
      return { rows, trace: {
        id: randomUUID(), purpose, query: cypher, parameters: inferenceValue(parameters) as Record<string, unknown>,
        rowCount: rows.length, durationMs, results: rows.slice(0, 20).map((row) => assistantResult(row)),
        limited, previewTruncated: rows.length > 20
      } }
    } finally { if (!reader) connection.close() }
  }
  assistantContext(eventId: string): { event: EventRecord; nodes: PlanNode[]; complete: boolean; traces: AssistantQuery[] } {
    const parameters = { dataset: DATASET, model: MODEL, eventId }
    const eventRead = this.assistantRead('Read current event', 'MATCH (n:GatherPlan {dataset: $dataset, model: $model, eventId: $eventId, id: $eventId}) RETURN n.kind AS kind, n.payload AS payload LIMIT 2', parameters, 2)
    if (!eventRead.rows.length) throw new EventNotFoundError('Event not found')
    if (eventRead.rows.length !== 1) throw new ValidationError('The event identifier is ambiguous')
    const event = eventSchema.parse(payload(eventRead.rows[0]))
    if (event.id !== eventId || event.eventId !== eventId || eventRead.rows[0].kind !== 'Event') throw new ValidationError('Stored event scope does not match its identity')
    const directory = this.assistantRead('Read event entity directory', 'MATCH (n:GatherPlan {dataset: $dataset, model: $model, eventId: $eventId}) RETURN n.id AS id, n.kind AS kind, n.payload AS payload LIMIT 301', parameters, 301)
    const nodes = directory.rows.slice(0, 300).map((row) => {
      const node = nodeSchema.parse(payload(row))
      if (node.eventId !== eventId || node.id !== row.id || node.kind !== row.kind) throw new ValidationError('Stored entity scope does not match its identity')
      return node
    })
    if (new Set(nodes.map((node) => node.id)).size !== nodes.length) throw new ValidationError('Stored entity identifiers are ambiguous')
    return { event, nodes, complete: directory.rows.length <= 300, traces: [eventRead.trace, directory.trace] }
  }
  assistantRelationships(eventId: string): { relationships: Relationship[]; complete: boolean; trace: AssistantQuery } {
    const read = this.assistantRead('Read recorded assignments and dependencies for analysis', 'MATCH (a:GatherPlan {dataset: $dataset, model: $model, eventId: $eventId})-[r]->(b:GatherPlan {dataset: $dataset, model: $model, eventId: $eventId}) WHERE r.dataset = $dataset AND r.model = $model AND r.eventId = $eventId RETURN r.id AS id, a.id AS source, b.id AS target, type(r) AS type, r.payload AS payload LIMIT 1201', { dataset: DATASET, model: MODEL, eventId }, 1201)
    const relationships = read.rows.slice(0, 1200).map((row) => {
      const edge = relationshipSchema.parse(payload(row))
      if (edge.eventId !== eventId || edge.id !== row.id || edge.source !== row.source || edge.target !== row.target || edge.type !== row.type) throw new ValidationError('Stored relationship scope does not match its endpoints')
      return edge
    })
    if (new Set(relationships.map((edge) => edge.id)).size !== relationships.length) throw new ValidationError('Stored relationship identifiers are ambiguous')
    return { relationships, complete: read.rows.length <= 1200, trace: read.trace }
  }
  runAssistantQuery(eventId: string, query: GeneratedQuery, reader: Connection): { trace: AssistantQuery; results: Record<string, unknown>[] } {
    const safe = validateReadQuery(query, eventId)
    const read = this.assistantRead(safe.purpose, safe.cypher, safe.parameters, safe.limit, reader)
    return { trace: read.trace, results: read.rows.map((row) => assistantResult(row, 6000)) }
  }
  getSnapshot(eventId?: string, session = this.session()): Snapshot {
    const events = session.run('Workspace events', queries.events, { kind: 'Event' }).map((row) => eventSchema.parse(payload(row)))
      .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id))
    const event = events.find((item) => item.id === eventId)
    if (eventId && !event) throw new EventNotFoundError('Event not found')
    let data: Dataset = { events, nodes: [], relationships: [] }
    if (event) {
      const parameters = { eventId: event.id }
      const nodes = session.run('Event records', queries.nodes, parameters).map((row) => nodeSchema.parse(payload(row))).filter((node) => node.kind !== 'Event')
      const relationships = session.run('Event relationships', queries.links, parameters).map((row) => relationshipSchema.parse(payload(row)))
      data = validateDataset({ events, nodes, relationships })
    }
    return { data, eventId: event?.id ?? null, source: 'relatedb', notice: 'RelateDB · one shared operational graph', queries: session.traces }
  }
  getGraph(eventId: string, id: string): GraphView {
    const session = this.session()
    const rows = session.run('View root', queries.inspect, { eventId, id })
    if (!rows.length) throw new RecordNotFoundError('This graph record does not exist in the current event')
    const root = nodeSchema.parse(payload(rows[0]))
    const neighbors = root.kind === 'Event'
      ? session.run('Event overview departments', queries.overview, { eventId, id, kind: 'Department' })
      : session.run('Available direct connections for contextual filters', queries.candidates, { eventId, id })
    if (root.kind === 'Vendor') neighbors.push(...session.run('Personnel assigned to supported activities', queries.vendorPersonnel, { eventId, id, activityKind: 'Activity', personKind: 'Person' }))
    const nodes = [root, ...neighbors.map((row) => nodeSchema.parse(payload(row)))]
    const unique = [...new Map(nodes.map((node) => [node.id, node])).values()]
    const relationships = session.run('Relationships within this view', queries.induced, { eventId, ids: unique.map((node) => node.id) }).map((row) => relationshipSchema.parse(payload(row)))
    const defaultNodeIds = unique.filter((node) => node.id === id || relationships.some((edge) =>
      ((edge.source === id && edge.target === node.id) || (edge.target === id && edge.source === node.id)) && defaultConnection(root, node, edge)
    )).map((node) => node.id)
    const parentNodeIds = hierarchyParentIds(id, relationships).filter((parentId) => unique.some((node) => node.id === parentId))
    return { rootId: id, nodes: unique, relationships, defaultNodeIds, parentNodeIds, queries: session.traces }
  }
  inspect(eventId: string, id: string): NodeContext {
    const session = this.session()
    const rows = session.run('Node details', queries.inspect, { eventId, id })
    if (!rows.length) throw new RecordNotFoundError('Node not found in this event')
    const node = nodeSchema.parse(payload(rows[0]))
    const relationships = session.run('Connected relationships', queries.context, { eventId, id }).map((row) => relationshipSchema.parse(payload(row)))
    const nodes = session.run('Connected entities', queries.connected, { eventId, id }).map((row) => nodeSchema.parse(payload(row)))
    return { node, nodes, relationships, queries: session.traces }
  }
  createEvent(input: CreateEventInput): Snapshot {
    const session = this.session()
    const id = `event-${randomUUID()}`
    const event = eventSchema.parse({ ...input, id, eventId: id, kind: 'Event', shortName: input.name.slice(0, 80), status: 'draft', attendeeTarget: 0, referenceAt: `${input.startDate}T08:00`, revision: 0 })
    session.run('Create event', queries.create, { id, eventId: id, kind: 'Event', payload: JSON.stringify(event), revision: 0 })
    return this.getSnapshot(id, session)
  }
  updateNode(eventId: string, id: string, patch: PatchNodeInput): Snapshot {
    const session = this.session()
    const data = this.getSnapshot(eventId, session).data
    const current = allNodes(data).find((node) => node.id === id && node.eventId === eventId)
    if (!current) throw new RecordNotFoundError('Node not found')
    if (current.revision !== patch.revision) throw new ConflictError('This record changed. Reload its details before saving again.')
    const fields = { ...current, ...patch, revision: current.revision + 1, startAt: patch.startAt ?? undefined, endAt: patch.endAt ?? undefined, dueAt: patch.dueAt ?? undefined }
    const next = current.kind === 'Event'
      ? eventSchema.parse({ ...data.events.find((event) => event.id === id), ...fields, shortName: fields.name.slice(0, 80) })
      : nodeSchema.parse(fields)
    try {
      validateDataset({ ...data, events: data.events.map((node) => node.id === id ? next : node), nodes: data.nodes.map((node) => node.id === id ? next : node) })
    } catch (error) { throw new ValidationError(error instanceof Error ? error.message : 'Invalid record change') }
    const rows = session.run('Save shared entity', queries.update, { eventId, id, revision: patch.revision, nextRevision: next.revision, payload: JSON.stringify(next) })
    if (!rows.length) throw new ConflictError('This record changed. Reload its details before saving again.')
    return this.getSnapshot(eventId, session)
  }
  /** Only the validated, approved diff reaches the shared JSON-payload store.
   * No model-generated text is ever run against this connection.
   */
  commitAgentChanges(eventId: string, expectedBefore: Dataset, after: Dataset, revalidate: () => void): { diff: ChangeSet; traces: AssistantQuery[] } {
    this.initialize()
    if (!this.connection) throw new DatabaseUnavailableError('Database connection unavailable')
    const connection = this.connection
    connection.setStatementTimeout(5000)
    connection.begin()
    const session = new QuerySession(connection)
    let committed = false
    try {
      const workspace = this.getSnapshot(undefined, session)
      const exists = workspace.data.events.some((n) => n.id === eventId)
      const actualBefore = exists ? eventState(this.getSnapshot(eventId, session).data, eventId) : { events: [], nodes: [], relationships: [] }
      if (fingerprint(actualBefore) !== fingerprint(eventState(expectedBefore, eventId))) throw new ConflictError('The database changed after this proposal. Request a fresh proposal before confirming.')
      revalidate()
      const diff = changes(actualBefore, after)
      for (const node of diff.nodes.created) {
        if (session.run('Check global entity identity', 'MATCH (n:GatherPlan {id:$id}) RETURN n.id AS id LIMIT 1', { id: node.id }).length) throw new ConflictError('A proposed entity identifier already exists. Request a fresh proposal.')
      }
      const writeStart = session.traces.length
      for (const edge of [...diff.relationships.removed, ...diff.relationships.updated]) session.run('Remove approved relationship', 'MATCH (a:GatherPlan {dataset:$dataset, model:$model, eventId:$eventId})-[r {dataset:$dataset, model:$model, eventId:$eventId, id:$id}]->(b:GatherPlan {dataset:$dataset, model:$model, eventId:$eventId}) DELETE r', { eventId, id: edge.id })
      for (const node of diff.nodes.removed) session.run('Remove approved entity', 'MATCH (n:GatherPlan {dataset:$dataset, model:$model, eventId:$eventId, id:$id}) DELETE n', { eventId, id: node.id })
      for (const node of diff.nodes.created) session.run('Create approved entity', queries.create, { eventId, id: node.id, kind: node.kind, revision: node.revision, payload: JSON.stringify(node) })
      for (const node of diff.nodes.updated) {
        const old = allNodes(actualBefore).find((n) => n.id === node.id)!
        if (!session.run('Update approved entity', queries.update, { eventId, id: node.id, revision: old.revision, nextRevision: node.revision, payload: JSON.stringify(node) }).length) throw new ConflictError('An entity changed during execution')
      }
      for (const edge of [...diff.relationships.created, ...diff.relationships.updated]) {
        const found = session.run('Check relationship identity', 'MATCH ()-[r {id:$id}]->() RETURN r.id AS id LIMIT 1', { id: edge.id })
        if (found.length) throw new ConflictError('A proposed relationship identifier already exists')
        session.run('Create approved relationship', `MATCH (a:GatherPlan {dataset:$dataset, model:$model, eventId:$eventId, id:$source}), (b:GatherPlan {dataset:$dataset, model:$model, eventId:$eventId, id:$target}) CREATE (a)-[r:${edge.type} {dataset:$dataset, model:$model, eventId:$eventId, id:$id, payload:$payload}]->(b) RETURN r.id AS id`, { eventId, id: edge.id, source: edge.source, target: edge.target, payload: JSON.stringify(edge) })
      }
      const writeEnd = session.traces.length
      const verified = eventState(this.getSnapshot(eventId, session).data, eventId)
      if (fingerprint(verified) !== fingerprint(eventState(after, eventId))) throw new ValidationError('Transaction verification did not match the approved changes')
      const bookmark = connection.commit()
      committed = true
      const committedState = eventState(this.getSnapshot(eventId, new QuerySession(connection)).data, eventId)
      if (fingerprint(committedState) !== fingerprint(verified)) throw new CommittedVerificationError('Commit completed, but its resulting state could not be verified. Refresh the graph before making another proposal.')
      log('info', 'assistant.transaction', 'committed_and_verified', { eventId, bookmark })
      return { diff: changes(actualBefore, committedState), traces: session.traces.slice(writeStart, writeEnd).filter((trace) => !trace.name.startsWith('Check')).map((trace) => ({ id: randomUUID(), purpose: trace.name, query: trace.cypher, parameters: trace.parameters, rowCount: trace.rowCount, durationMs: trace.elapsedMs ?? 0, results: trace.rows, limited: false, previewTruncated: trace.truncated, mode: 'write' as const })) }
    } catch (error) {
      if (committed) throw new CommittedVerificationError('The transaction committed, but post-commit verification failed. Do not repeat it; refresh the graph and review server diagnostics.', { cause: error })
      try { connection.rollback() } catch (rollbackError) { log('error', 'assistant.transaction', 'rollback_failed', { error: rollbackError }) }
      log('error', 'assistant.transaction', 'rolled_back', { eventId, error })
      throw error
    }
  }
  close(): void {
    const connection = this.connection
    const database = this.database
    this.connection = undefined
    this.database = undefined
    try { connection?.close() } finally { database?.close() }
  }
}
