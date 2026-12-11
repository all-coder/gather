import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { useNodes, useWorkspace } from '../context/WorkspaceContext'
import { Badge, Button, Card, EmptyState, PageHeader, SearchInput } from '../components/ui'
import { dateLabel, matches } from '../lib/format'
import { interval } from '../lib/planning'
export function Agenda(): React.JSX.Element {
  const { event, openNode } = useWorkspace()
  const nodes = useNodes()
  const [query, setQuery] = useState('')
  const activities = nodes.filter((node) => node.kind === 'Activity' && matches(query, node.name, node.description, node.role)).sort((a, b) => a.startAt!.localeCompare(b.startAt!) || a.id.localeCompare(b.id))
  return <>
    <PageHeader title="Agenda" description="The same scheduled activities from your Event Graph, in event local time." action={<Button onClick={() => { if (event) openNode(event.id) }}>Event Graph<ArrowUpRight size={15} /></Button>} />
    <div className="toolbar"><SearchInput value={query} onChange={setQuery} placeholder="Find an activity…" /><span className="text-small muted">{activities.length} activities</span></div>
    <div className="agenda-list">{activities.map((node) => <Card key={node.id} className="agenda-row"><div className="agenda-time"><strong>{interval(node)}</strong><small>{dateLabel(node.startAt!.slice(0, 10))}</small></div><div className="agenda-body"><div className="agenda-title"><h2><button className="quiet-link" onClick={() => openNode(node.id)}>{node.name}<ArrowUpRight size={15} /></button></h2><Badge status={node.status} /></div><p>{node.description}</p><span className="text-small muted">{node.role}</span></div></Card>)}</div>
    {!activities.length && <EmptyState title="No activities to show" description="No scheduled activities match your search." />}
  </>
}
