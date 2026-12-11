import type { PlanNode, Relationship } from './schema.js'

export const connectionGroups = [
  ['activities', 'Activities'], ['coordinators', 'Coordinators'], ['managers', 'Managers'],
  ['volunteers', 'Volunteers'], ['personnel', 'Personnel'], ['vendors', 'Vendors'],
  ['resources', 'Resources'], ['tasks', 'Tasks'], ['commitments', 'Commitments'],
  ['departments', 'Departments'], ['messages', 'Messages']
] as const
export type ConnectionGroup = typeof connectionGroups[number][0]
export function hierarchyParentIds(rootId: string, relationships: Relationship[]): string[] {
  return [...new Set(relationships.flatMap((edge) => {
    if (edge.target === rootId && ['CONTAINS', 'SUPERVISES', 'POINT_OF_CONTACT'].includes(edge.type)) return [edge.source]
    if (edge.source === rootId && edge.type === 'REPORTS_TO') return [edge.target]
    return []
  }))]
}
export function connectionGroup(node: PlanNode): ConnectionGroup | null {
  if (node.kind === 'Person') {
    if (node.personType === 'coordinator') return 'coordinators'
    if (node.personType === 'manager') return 'managers'
    if (node.personType === 'volunteer') return 'volunteers'
    return 'personnel'
  }
  const group: Partial<Record<PlanNode['kind'], ConnectionGroup>> = {
    Activity: 'activities', Department: 'departments', Vendor: 'vendors', Resource: 'resources',
    Task: 'tasks', Commitment: 'commitments', Message: 'messages'
  }
  return group[node.kind] ?? null
}
export function defaultConnection(root: PlanNode, other: PlanNode, edge: Relationship): boolean {
  const outgoing = edge.source === root.id
  if (root.kind === 'Event') return outgoing && edge.type === 'CONTAINS' && other.kind === 'Department'
  if (root.kind === 'Department') return outgoing && (
    (other.kind === 'Activity' && ['CONTAINS', 'SUPPORTS'].includes(edge.type)) || edge.type === 'POINT_OF_CONTACT'
  )
  if (root.kind === 'Activity') return !outgoing && other.kind === 'Person' && (
    (other.personType === 'manager' && edge.type === 'MANAGES') ||
    (other.personType === 'volunteer' && edge.type === 'ASSIGNED_TO')
  )
  if (root.kind === 'Vendor') return (outgoing && edge.type === 'SERVES' && other.kind === 'Activity') ||
    (!outgoing && edge.type === 'COORDINATES_WITH' && other.personType === 'manager')
  if (root.kind === 'Person') {
    if (root.personType === 'coordinator') return !outgoing && edge.type === 'REPORTS_TO'
    if (root.personType === 'manager') return outgoing && (
      (edge.type === 'MANAGES' && other.kind === 'Activity') || edge.type === 'SUPERVISES' ||
      (edge.type === 'COORDINATES_WITH' && other.kind === 'Vendor')
    )
    if (root.personType === 'volunteer') return (outgoing && edge.type === 'ASSIGNED_TO' && other.kind === 'Activity') ||
      (!outgoing && edge.type === 'SUPERVISES' && other.personType === 'manager')
    return other.kind !== 'Department' && other.kind !== 'Event'
  }
  return other.kind !== 'Event' && other.kind !== 'Department'
}
