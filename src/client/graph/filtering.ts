import type { GraphView, PlanNode, Relationship } from '../../shared/schema'

export function visibleGraph(view: GraphView | null, requested?: string[]): { ids: Set<string>; nodes: PlanNode[]; relationships: Relationship[] } {
  const available = new Set(view?.nodes.map((node) => node.id))
  const ids = new Set((requested ?? view?.defaultNodeIds ?? []).filter((id) => available.has(id)))
  if (view && available.has(view.rootId)) ids.add(view.rootId)
  return {
    ids, nodes: view?.nodes.filter((node) => ids.has(node.id)) ?? [],
    relationships: view?.relationships.filter((edge) => ids.has(edge.source) && ids.has(edge.target)) ?? []
  }
}
