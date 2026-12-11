import { useState } from 'react'
import { ArrowUpRight, Mail } from 'lucide-react'
import { useNodes, useWorkspace } from '../context/WorkspaceContext'
import { Badge, Button, EmptyState, PageHeader, SearchInput } from '../components/ui'
import { QueryInspector } from '../components/QueryInspector'
import { matches } from '../lib/format'
import { kindLabel, when } from '../lib/planning'
export function Inbox(): React.JSX.Element {
  const { snapshot, openNode } = useWorkspace()
  const nodes = useNodes()
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const messages = nodes.filter((node) => node.kind === 'Message' && matches(query, node.name, node.description)).sort((a, b) => (b.receivedAt ?? '').localeCompare(a.receivedAt ?? ''))
  const message = messages.find((node) => node.id === selectedId) ?? messages[0]
  const connectedIds = new Set(snapshot?.data.relationships.filter((edge) => edge.source === message?.id || edge.target === message?.id).flatMap((edge) => [edge.source, edge.target]))
  const connected = nodes.filter((node) => node.id !== message?.id && connectedIds.has(node.id))
  return <>
    <PageHeader title="Inbox" description="Recorded conversations, connected to the event graph." />
    <div className="toolbar"><SearchInput value={query} onChange={setQuery} placeholder="Find a communication…" /><span className="muted text-small">Recorded messages · no external inbox connected</span></div>
    {message ? <section className="inbox-layout"><div className="inbox-list" aria-label="Communications">{messages.map((item) => <button key={item.id} className={`message-item ${message.id === item.id ? 'selected' : ''}`} onClick={() => setSelectedId(item.id)}><span className="message-date">{when(item.receivedAt)}{item.unread && <span className="unread-dot" aria-label="Unread" />}</span><strong>{item.name}</strong><p>{item.description}</p></button>)}</div><article className="message-view"><div className="eyebrow"><Mail size={15} />Recorded communication</div><h2>{message.name}</h2><p className="muted text-small">{when(message.receivedAt)}</p><p className="message-body">{message.description}</p><h3>Connected records</h3><div className="message-connections">{connected.map((node) => <button key={node.id} className="message-connection" onClick={() => openNode(node.id)}><span><small>{kindLabel(node.kind)}</small><strong>{node.name}</strong></span><Badge status={node.status} /><ArrowUpRight size={15} /></button>)}{!connected.length && <p className="muted">No connected operational records.</p>}</div><Button onClick={() => openNode(message.id)}>Inspect in Event Graph<ArrowUpRight size={15} /></Button><p className="page-footnote">Relationships and commitments are recorded explicitly. No AI extraction or external integration runs.</p></article></section> : <EmptyState title="No communications yet" description="Recorded messages and their connected commitments will appear here." />}
    <QueryInspector queries={snapshot?.queries ?? []} />
  </>
}
