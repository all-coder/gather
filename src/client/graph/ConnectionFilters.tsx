import { connectionGroup, connectionGroups } from '../../shared/graphPolicy'
import type { GraphView } from '../../shared/schema'
import { Button } from '../components/ui'

export function ConnectionFilters({ view, selectedIds, onChange }: { view: GraphView; selectedIds: Set<string>; onChange: (ids: string[]) => void }): React.JSX.Element {
  const parents = new Set(view.parentNodeIds)
  const parentCount = view.parentNodeIds.filter((id) => selectedIds.has(id)).length
  const toggleIds = (ids: string[], hide: boolean): void => {
    const next = new Set(selectedIds)
    ids.forEach((id) => { if (hide) next.delete(id); else next.add(id) })
    next.add(view.rootId)
    onChange([...next])
  }
  return <div className="connection-filters" aria-label="Visible connections">
    <span className="filter-label">Connections</span>
    {!!parents.size && <button className={`connection-chip parent-chip ${parentCount ? 'active' : ''}`} aria-pressed={parentCount === parents.size ? true : parentCount ? 'mixed' : false} title={`Hierarchy parents: ${view.nodes.filter((node) => parents.has(node.id)).map((node) => node.name).join(', ')}`} onClick={() => toggleIds(view.parentNodeIds, parentCount === parents.size)}>Parent<span>{parentCount}/{parents.size}</span></button>}
    {connectionGroups.map(([group, label]) => {
      const ids = view.nodes.filter((node) => node.id !== view.rootId && !parents.has(node.id) && connectionGroup(node) === group).map((node) => node.id)
      if (!ids.length) return null
      const count = ids.filter((id) => selectedIds.has(id)).length
      const toggle = (): void => toggleIds(ids, count === ids.length)
      return <button key={group} className={`connection-chip ${count ? 'active' : ''}`} aria-pressed={count === ids.length ? true : count ? 'mixed' : false} title={`${count} of ${ids.length} visible. ${count === ids.length ? 'Hide' : 'Show'} all ${label.toLowerCase()}.`} onClick={toggle}>{label}<span>{count}/{ids.length}</span></button>
    })}
    <Button variant="ghost" className="filter-reset" onClick={() => onChange(view.defaultNodeIds)}>Default</Button>
    <Button variant="ghost" className="filter-reset" onClick={() => onChange(view.nodes.map((node) => node.id))}>All</Button>
  </div>
}
