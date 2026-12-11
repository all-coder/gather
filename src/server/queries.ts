import type { Connection, ParamValue } from '@relate/relate'
import { DATASET, MODEL } from '../../data/seed.ts'
import type { QueryTrace } from '../shared/schema.ts'
import { log, registerDiagnosticNames } from './diagnostics.ts'

const scope = 'dataset: $dataset, model: $model, eventId: $eventId'
export const queries = {
  events: 'MATCH (n:GatherPlan {dataset: $dataset, model: $model, kind: $kind}) RETURN n.payload AS payload',
  nodes: `MATCH (n:GatherPlan {${scope}}) RETURN n.payload AS payload`,
  links: `MATCH (a:GatherPlan {${scope}})-[r]->(b:GatherPlan {${scope}}) WHERE r.dataset = $dataset AND r.model = $model RETURN r.payload AS payload`,
  overview: `MATCH (root:GatherPlan {${scope}, id: $id})-[r:CONTAINS]->(n:GatherPlan {${scope}, kind: $kind}) WHERE r.dataset = $dataset AND r.model = $model RETURN DISTINCT n.payload AS payload`,
  candidates: `MATCH (root:GatherPlan {${scope}, id: $id})-[r]-(n:GatherPlan {${scope}}) WHERE r.dataset = $dataset AND r.model = $model RETURN DISTINCT n.payload AS payload`,
  vendorPersonnel: `MATCH (root:GatherPlan {${scope}, id: $id})-[service:SERVES]->(activity:GatherPlan {${scope}, kind: $activityKind})<-[assignment:ASSIGNED_TO]-(n:GatherPlan {${scope}, kind: $personKind}) WHERE service.dataset = $dataset AND service.model = $model AND assignment.dataset = $dataset AND assignment.model = $model RETURN DISTINCT n.payload AS payload`,
  induced: `MATCH (a:GatherPlan {${scope}})-[r]->(b:GatherPlan {${scope}}) WHERE a.id IN $ids AND b.id IN $ids AND r.dataset = $dataset AND r.model = $model RETURN r.payload AS payload`,
  inspect: `MATCH (n:GatherPlan {${scope}, id: $id}) RETURN n.payload AS payload`,
  context: `MATCH (n:GatherPlan {${scope}, id: $id})-[r]-(other:GatherPlan {${scope}}) WHERE r.dataset = $dataset AND r.model = $model RETURN r.payload AS payload`,
  connected: `MATCH (n:GatherPlan {${scope}, id: $id})-[r]-(other:GatherPlan {${scope}}) WHERE r.dataset = $dataset AND r.model = $model RETURN DISTINCT other.payload AS payload`,
  update: `MATCH (n:GatherPlan {${scope}, id: $id}) WHERE n.revision = $revision SET n.payload = $payload, n.revision = $nextRevision RETURN n.id AS id`,
  create: 'CREATE (n:GatherPlan {dataset: $dataset, model: $model, id: $id, eventId: $eventId, kind: $kind, payload: $payload, revision: $revision}) RETURN n.id AS id'
} as const

export class QuerySession {
  readonly traces: QueryTrace[] = []
  private readonly connection: Connection
  constructor(connection: Connection) { this.connection = connection }
  run(name: string, cypher: string, parameters: Record<string, ParamValue> = {}): Record<string, unknown>[] {
    const bound = { dataset: DATASET, model: MODEL, ...parameters }
    const started = performance.now()
    try {
      const result = this.connection.query(cypher, bound)
      const rows = result.rows
      registerDiagnosticNames(rows)
      this.traces.push({ name, cypher, parameters: bound, rows: rows.slice(0, 30), elapsedMs: result.consume().elapsedMs, rowCount: rows.length, truncated: rows.length > 30 })
      log('debug', 'database.query', 'completed', { name, cypher, parameters: bound, rowCount: rows.length, durationMs: performance.now() - started })
      return rows
    } catch (error) {
      log('error', 'database.query', 'failed', { name, cypher, parameters: bound, error, durationMs: performance.now() - started })
      throw error
    }
  }
}
