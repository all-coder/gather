import type { Connection } from '@relate/relate'
import { allNodes, datasetSchema, relationshipTypes, type Dataset, type PlanNode, type RelationshipType } from '../src/shared/schema.ts'
import events from './seed/events.json' with { type: 'json' }
import departments from './seed/departments.json' with { type: 'json' }
import activities from './seed/activities.json' with { type: 'json' }
import tasks from './seed/tasks.json' with { type: 'json' }
import people from './seed/people.json' with { type: 'json' }
import vendors from './seed/vendors.json' with { type: 'json' }
import resources from './seed/resources.json' with { type: 'json' }
import commitments from './seed/commitments.json' with { type: 'json' }
import messages from './seed/messages.json' with { type: 'json' }
import relationships from './seed/relationships.json' with { type: 'json' }

export const DATASET = 'gather-prototype-v1'
export const MODEL = 'hierarchy-v3'
export const endpoints: Record<RelationshipType, [string[], string[]]> = {
  CONTAINS: [['Event', 'Department'], ['Department', 'Activity', 'Task']],
  POINT_OF_CONTACT: [['Department'], ['Person']], REPORTS_TO: [['Person'], ['Person']],
  MANAGES: [['Person'], ['Department', 'Activity']], SUPERVISES: [['Person'], ['Person']],
  PERFORMS: [['Person'], ['Task']], ASSIGNED_TO: [['Person'], ['Department', 'Activity']],
  SERVES: [['Vendor'], ['Department', 'Activity']], PROVIDES: [['Vendor'], ['Resource']],
  COORDINATES_WITH: [['Person', 'Department'], ['Vendor', 'Department']],
  SUPPORTS: [['Department'], ['Activity']], DEPENDS_ON: [['Activity', 'Task'], ['Activity', 'Task']],
  REQUIRES: [['Activity', 'Task'], ['Resource']], MADE: [['Person', 'Vendor'], ['Commitment']],
  CONCERNS: [['Commitment'], ['Activity', 'Task']], ABOUT: [['Message'], ['Activity', 'Task', 'Vendor', 'Commitment']]
}
export function validateDataset(input: unknown): Dataset {
  const data = datasetSchema.parse(input)
  const nodes = new Map<string, PlanNode>()
  const events = new Map(data.events.map((event) => [event.id, event]))
  for (const node of allNodes(data)) {
    if (nodes.has(node.id)) throw new Error(`Duplicate entity: ${node.id}`)
    nodes.set(node.id, node)
    const event = events.get(node.eventId)
    if (!event) throw new Error(`Missing event: ${node.eventId}`)
    if (node.kind === 'Event' && node.id !== node.eventId) throw new Error('Event scope mismatch')
    if (node.kind === 'Activity' && (!node.startAt || !node.endAt)) throw new Error(`Missing activity schedule: ${node.id}`)
    if (node.kind === 'Person' && !node.personType) throw new Error(`Missing person type: ${node.id}`)
    if (node.startAt && node.endAt && node.endAt <= node.startAt) throw new Error(`Invalid interval: ${node.id}`)
    const periods = [...(node.availabilitySlots ?? [])].sort((a, b) => a.startAt.localeCompare(b.startAt))
    if (periods.some((period, index) => index > 0 && period.startAt < periods[index - 1].endAt)) throw new Error(`Overlapping availability: ${node.id}`)
    if (node.kind === 'Activity' && (node.startAt!.slice(0, 10) < event.startDate || node.endAt!.slice(0, 10) > event.endDate)) throw new Error(`Activity outside event dates: ${node.id}`)
  }
  for (const event of data.events) if (event.endDate < event.startDate) throw new Error(`Invalid dates: ${event.id}`)
  if (data.nodes.some((node) => node.kind === 'Event')) throw new Error('Events belong in the event collection')
  const ids = new Set<string>()
  const triples = new Set<string>()
  const departmentalContacts = new Set<string>()
  for (const edge of data.relationships) {
    const source = nodes.get(edge.source)
    const target = nodes.get(edge.target)
    if (ids.has(edge.id) || nodes.has(edge.id)) throw new Error(`Duplicate relationship id: ${edge.id}`)
    ids.add(edge.id)
    if (!source || !target || source.eventId !== edge.eventId || target.eventId !== edge.eventId || source.id === target.id) throw new Error(`Invalid relationship scope: ${edge.id}`)
    const [from, to] = endpoints[edge.type]
    if (!from.includes(source.kind) || !to.includes(target.kind)) throw new Error(`Invalid relationship endpoints: ${edge.id}`)
    if (edge.type === 'MANAGES' && source.personType !== 'manager') throw new Error(`Management requires a manager: ${edge.id}`)
    if (edge.type === 'POINT_OF_CONTACT') {
      if (target.personType !== 'coordinator' || departmentalContacts.has(source.id)) throw new Error(`Invalid or duplicate department contact: ${edge.id}`)
      departmentalContacts.add(source.id)
    }
    if (edge.type === 'REPORTS_TO' && (source.personType !== 'manager' || target.personType !== 'coordinator')) throw new Error(`Invalid reporting roles: ${edge.id}`)
    if (edge.type === 'SUPERVISES' && (source.personType !== 'manager' || target.personType !== 'volunteer')) throw new Error(`Invalid supervision roles: ${edge.id}`)
    if (edge.type === 'COORDINATES_WITH' && !((source.kind === 'Person' && target.kind === 'Vendor') || (source.kind === 'Department' && target.kind === 'Department'))) throw new Error(`Invalid coordination: ${edge.id}`)
    if (edge.type === 'CONTAINS' && !((source.kind === 'Event' && target.kind === 'Department') || (source.kind === 'Department' && ['Activity', 'Task'].includes(target.kind)))) throw new Error(`Invalid hierarchy: ${edge.id}`)
    if (edge.startAt && edge.endAt && edge.endAt <= edge.startAt) throw new Error(`Invalid assignment interval: ${edge.id}`)
    const triple = `${edge.source}|${edge.type}|${edge.target}`
    if (triples.has(triple)) throw new Error(`Duplicate relationship: ${edge.id}`)
    triples.add(triple)
  }
  return data
}
export function loadSeedData(): Dataset {
  const data = validateDataset({ events, nodes: [...departments, ...activities, ...tasks, ...people, ...vendors, ...resources, ...commitments, ...messages], relationships })
  for (const department of data.nodes.filter((node) => node.kind === 'Department')) {
    if (!data.relationships.some((edge) => edge.type === 'POINT_OF_CONTACT' && edge.source === department.id)) throw new Error(`Missing seed department contact: ${department.id}`)
  }
  return data
}
export function seedDatabase(connection: Connection, data: Dataset): void {
  const valid = validateDataset(data)
  connection.begin()
  try {
    for (const node of allNodes(valid)) {
      connection.query(
        'MERGE (n:GatherPlan {dataset: $dataset, model: $model, id: $id}) ON CREATE SET n.eventId = $eventId, n.kind = $kind, n.payload = $payload, n.revision = $revision',
        { dataset: DATASET, model: MODEL, id: node.id, eventId: node.eventId, kind: node.kind, payload: JSON.stringify(node), revision: node.revision }
      )
    }
    for (const edge of valid.relationships) {
      if (!relationshipTypes.includes(edge.type)) throw new Error('Unsupported relationship type')
      const bound = { dataset: DATASET, model: MODEL, id: edge.id }
      const existing = connection.query('MATCH ()-[r {dataset: $dataset, model: $model, id: $id}]->() RETURN r.id AS id', bound)
      if (existing.rows.length) continue
      connection.query(
        'MATCH (a:GatherPlan {dataset: $dataset, model: $model, id: $source}), (b:GatherPlan {dataset: $dataset, model: $model, id: $target}) ' +
        `CREATE (a)-[:${edge.type} {dataset: $dataset, model: $model, id: $id, eventId: $eventId, payload: $payload}]->(b)`,
        { ...bound, eventId: edge.eventId, source: edge.source, target: edge.target, payload: JSON.stringify(edge) }
      )
    }
    connection.commit()
  } catch (error) {
    try { connection.rollback() } catch {
      // preserve the original database error
    }
    throw error
  }
}
