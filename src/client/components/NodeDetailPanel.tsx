import { useEffect, useState } from 'react'
import { ArrowUpRight, Expand, Pencil, Sparkles, X } from 'lucide-react'
import { isDone, type NodeContext, type PlanNode } from '../../shared/schema'
import { useNodes, useWorkspace } from '../context/WorkspaceContext'
import { inspectNode } from '../lib/api'
import { category, entityRole } from '../graph/presentation'
import { interval, when } from '../lib/planning'
import { Badge, Button } from './ui'
import { Availability } from './Availability'
import { CopyButton } from './CopyButton'
import { EntityEditor } from './EntityEditor'
import { QueryInspector } from './QueryInspector'

export function NodeDetailPanel({ node }: { node: PlanNode }): React.JSX.Element {
  const { event, snapshot, graphRevision, closePanels, expandNode, openAssistant } = useWorkspace()
  const eventNodes = useNodes()
  const [context, setContext] = useState<NodeContext | null>(null)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const [retry, setRetry] = useState(0)
  const eventId = event?.id
  useEffect(() => {
    const controller = new AbortController()
    setContext(null); setError('')
    if (eventId) void inspectNode(eventId, node.id, controller.signal).then((result) => {
      if (!controller.signal.aborted) setContext(result)
    }).catch((failure: unknown) => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Unable to read this record.') })
    return () => controller.abort()
  }, [eventId, node.id, node.revision, graphRevision, retry])
  const record = context?.node ?? node
  const related = context?.nodes ?? []
  const edges = context?.relationships ?? []
  const dependencyIds = new Set(edges.filter((edge) => edge.type === 'DEPENDS_ON' && edge.source === record.id).map((edge) => edge.target))
  const dependentIds = new Set(edges.filter((edge) => edge.type === 'DEPENDS_ON' && edge.target === record.id).map((edge) => edge.source))
  const reportingIds = new Set(edges.filter((edge) => (edge.type === 'REPORTS_TO' && edge.target === record.id) || (edge.type === 'SUPERVISES' && edge.source === record.id)).map((edge) => edge.type === 'REPORTS_TO' ? edge.source : edge.target))
  const contactIds = new Set(edges.filter((edge) => edge.type === 'POINT_OF_CONTACT' && edge.source === record.id).map((edge) => edge.target))
  const otherPeople = related.filter((item) => item.kind === 'Person' && !reportingIds.has(item.id) && !contactIds.has(item.id))
  const activities = (record.kind === 'Event' ? eventNodes : related).filter((item) => item.kind === 'Activity' && !dependencyIds.has(item.id) && !dependentIds.has(item.id) && (record.kind !== 'Event' || (item.startAt ?? '') >= (event?.referenceAt ?? ''))).sort((a, b) => (a.startAt ?? '').localeCompare(b.startAt ?? ''))
  const tasks = related.filter((item) => item.kind === 'Task' && !dependencyIds.has(item.id) && !dependentIds.has(item.id)).sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999'))
  const links = (title: string, items: PlanNode[], open = true): React.JSX.Element | null => items.length ? <details className="detail-section" open={open}><summary>{title}<span>{items.length}</span></summary><div className="connection-list">{items.map((item) => {
    const assignments = edges.filter((edge) => edge.source === item.id || edge.target === item.id)
    return <div className="related-record" key={item.id}><button className="quiet-link" onClick={() => expandNode(item.id)}><i className="entity-dot" style={{ background: category(item).color }} /><span>{item.name}{item.kind === 'Person' || item.kind === 'Vendor' ? <small>({entityRole(item)})</small> : null}</span><ArrowUpRight size={13} /></button>
      {item.kind === 'Activity' && <small>{when(item.startAt).split(',')[0]} · {interval(item)}</small>}{item.dueAt && <small>Due {when(item.dueAt)}</small>}
      {assignments.map((edge) => <small key={edge.id}>{edge.label}{edge.responsibility ? ` · ${edge.responsibility}` : ''}{edge.startAt ? ` · ${when(edge.startAt)}${edge.endAt ? `–${edge.endAt.slice(11)}` : ''}` : ''}{edge.dueAt ? ` · due ${when(edge.dueAt)}` : ''}</small>)}
    </div>
  })}</div></details> : null
  return <section className="node-detail" aria-label="Entity information" onKeyDown={(key) => { if (key.key === 'Escape') closePanels() }}>
    <div className="detail-heading"><span className="eyebrow"><i className="entity-dot" style={{ background: category(record).color }} />{entityRole(record)}</span><Button variant="ghost" className="icon-button" aria-label="Close information" onClick={closePanels}><X size={17} /></Button></div>
    <h2>{record.name}</h2><div className="detail-badges"><Badge status={record.status} />{record.role && <span className="record-role">{record.role}</span>}</div>
    {!context && !error && <p role="status" className="text-small muted">Reading connected records…</p>}
    {error && <div className="form-error" role="alert">{error}<Button variant="ghost" onClick={() => { setEditing(false); setRetry(retry + 1) }}>Reload record</Button></div>}
    {editing ? <EntityEditor key={record.revision} record={record} onClose={() => setEditing(false)} onReload={() => { setEditing(false); setRetry((previous) => previous + 1) }} /> : <>
      <div className="detail-actions"><Button onClick={() => expandNode(record.id)}><Expand size={14} />Explore</Button><Button disabled={!context} onClick={() => setEditing(true)}><Pencil size={14} />Edit</Button><Button variant="ghost" onClick={openAssistant}><Sparkles size={14} />Ask assistant</Button></div>
      {record.description && <p className="detail-description">{record.description}</p>}
      {(record.email || record.phone) && <div className="contact-details">{record.email && <div><span><small>Email</small><a href={`mailto:${record.email}`}>{record.email}</a></span><CopyButton value={record.email} label="Copy email" /></div>}{record.phone && <div><span><small>Phone</small><a href={`tel:${record.phone}`}>{record.phone}</a></span><CopyButton value={record.phone} label="Copy phone number" /></div>}</div>}
      {(record.startAt || record.dueAt) && <div className="schedule-summary">{record.startAt && <div><small>Scheduled · event local time</small><strong>{when(record.startAt)}{record.endAt ? ` – ${when(record.endAt)}` : ''}</strong></div>}{record.dueAt && <div><small>Deadline</small><strong>{when(record.dueAt)}</strong></div>}</div>}
      {record.responsibilities && <details className="detail-section" open><summary>Responsibilities</summary><p>{record.responsibilities}</p></details>}
      {['Person', 'Vendor'].includes(record.kind) && <details className="detail-section" open><summary>Availability</summary><Availability node={record} /></details>}
      {(record.services || record.requirements || record.capacity) && <details className="detail-section" open><summary>{record.kind === 'Vendor' ? 'Services' : 'Requirements & capacity'}</summary>{record.services && <p>{record.services}</p>}{record.requirements && <p>{record.requirements}</p>}{record.capacity && <p>Recorded quantity / capacity: {record.capacity}</p>}</details>}
      {links('Department point of contact', related.filter((item) => contactIds.has(item.id)))}
      {links('Direct reporting personnel', related.filter((item) => reportingIds.has(item.id)))}
      {links('Coordinators', otherPeople.filter((item) => item.personType === 'coordinator'))}
      {links(record.personType === 'volunteer' ? 'Supervising managers' : 'Responsible managers', otherPeople.filter((item) => item.personType === 'manager'))}
      {links('Assigned volunteers', otherPeople.filter((item) => item.personType === 'volunteer'))}
      {links('Instructors & personnel', otherPeople.filter((item) => !['coordinator', 'manager', 'volunteer'].includes(item.personType ?? '')))}
      {links(record.kind === 'Event' ? 'Upcoming activities' : 'Scheduled activities', record.kind === 'Event' ? activities.slice(0, 4) : activities)}
      {links('Associated vendors', related.filter((item) => item.kind === 'Vendor'))}
      {links('Tasks & deadlines', tasks.filter((item) => !isDone(item)))}
      {links('Commitments', related.filter((item) => item.kind === 'Commitment'))}
      {links('Prerequisites', related.filter((item) => dependencyIds.has(item.id)), false)}
      {links('Dependent work', related.filter((item) => dependentIds.has(item.id)), false)}
      {links('Completed tasks', tasks.filter(isDone), false)}
      {links('Resources', related.filter((item) => item.kind === 'Resource'), false)}
      {links('Departments', related.filter((item) => item.kind === 'Department'), false)}
      {links('Event', related.filter((item) => item.kind === 'Event'), false)}
      {links('Recorded messages', related.filter((item) => item.kind === 'Message'), false)}
      {context && !related.length && <p className="inline-notice">No connected records yet.</p>}
      <QueryInspector queries={[...(record.kind === 'Event' ? snapshot?.queries ?? [] : []), ...(context?.queries ?? [])]} />
      <details className="dependency-details"><summary>Record identity</summary><code>{record.id}</code><p>Revision {record.revision} · shared across all views</p></details>
    </>}
  </section>
}
