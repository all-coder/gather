import { DATASET, MODEL } from '../../../data/seed.ts'
import type { PlanNode, Relationship } from '../../shared/schema.ts'

export const databaseSchema = `Operational storage: GatherPlan nodes scoped by dataset=${DATASET}, model=${MODEL}, eventId. Node native fields are id,eventId,dataset,model,kind,payload (JSON STRING),revision; semantic fields are stored inside payload. Relationships store identity/scope and payload JSON strings. Historical models are excluded.
QUERY TARGET: a disposable, native READ-ONLY view of the selected event. The view faithfully exposes decoded scalar fields as native properties and each node's kind as an additional label (e.g. Person, Department, Activity), alongside GatherPlan. Thus n.name, n.personType, n.role, n.startAt, n.email etc ARE native query properties in this view. The original JSON string remains n.payload; do not use n.payload.name. Structured availabilitySlots remains inside payload for backend decoding, because nested maps cannot be stored as native properties. Edge scalar fields (label,responsibility,startAt,endAt,etc) are native too. No operational records are changed.
The supplied storedEventSchema lists actual labels, native fields and directed relationships in this view. Optional fields may be absent/null; absence of a field is not a confirmed negative.
Dates: YYYY-MM-DD; schedules and assignments: event-local YYYY-MM-DDTHH:mm. availabilitySlots: [{startAt,endAt,status:available/unavailable/unknown,note?}]. Free-text availability does not establish a confirmed period. referenceAt is the stored event planning reference, not wall-clock now.
Use native Cypher with parameterized values: multiple/OPTIONAL MATCH, WITH, relationship alternatives, bounded multi-hop paths, subqueries, filtering, projections and aggregations. Native classify/EXPLAIN validates syntax and read-only classification; unknown-schema notifications are recoverable errors. Procedures, external sources, administration and mutations are unavailable.
Each query is capped at 60 returned rows with overflow detection and a 5-second native statement timeout. Keep aggregated collections focused. Failed, empty and capped reads differ; no fallback query replaces a failed targeted read. The directory supplies identities/roles, not relationship evidence. Deterministic timing/hypothetical analysis uses the same captured event graph; unknown staffing, availability and qualifications remain unknown.`

export function storedEventSchema(nodes: PlanNode[], edges: Relationship[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  return {
    nodeCount: nodes.length, relationshipCount: edges.length,
    labels: ['GatherPlan', ...new Set(nodes.map((node) => node.kind))],
    nodeProperties: ['dataset', 'model', 'payload', ...new Set(nodes.flatMap((node) => Object.entries(node).filter(([, value]) => value === null || ['string', 'number', 'boolean'].includes(typeof value)).map(([key]) => key)))],
    structuredPayloadFields: ['availabilitySlots'],
    relationshipProperties: ['dataset', 'model', 'payload', ...new Set(edges.flatMap((edge) => Object.keys(edge)))],
    relationshipDirections: [...new Set(edges.map((edge) => {
      const from = byId.get(edge.source), to = byId.get(edge.target)
      return `${from?.kind}${from?.personType ? `(${from.personType})` : ''} -[${edge.type}]-> ${to?.kind}${to?.personType ? `(${to.personType})` : ''}`
    }))]
  }
}
