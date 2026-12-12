import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowUpRight, ChevronRight, PanelRightClose, PanelRightOpen, RefreshCw, Sparkles } from 'lucide-react'
import type { GraphView } from '../../shared/schema'
import { useNodes, useWorkspace } from '../context/WorkspaceContext'
import { Button, EmptyState } from '../components/ui'
import { NodeDetailPanel } from '../components/NodeDetailPanel'
import { AssistantSidebar } from '../components/AssistantSidebar'
import { QueryInspector } from '../components/QueryInspector'
import { GraphCanvas } from '../graph/GraphCanvas'
import { ConnectionFilters } from '../graph/ConnectionFilters'
import { visibleGraph } from '../graph/filtering'
import { categories, category } from '../graph/presentation'
import { interval } from '../lib/planning'
import { getGraphView } from '../lib/api'
import { useAssistantWidth } from '../assistant/useAssistantWidth'

export function EventGraph(): React.JSX.Element {
  const { snapshot, event, assistant, graphRevision, selectedId, selectNode, trail, expandNode, goToLevel, mode, openAssistant, openInspector, closePanels } = useWorkspace()
  const assistantWidth = useAssistantWidth(mode === 'assistant')
  const nodes = useNodes()
  const path = trail.length ? trail : event ? [event.id] : []
  const rootId = path.at(-1) ?? ''
  const [view, setView] = useState<GraphView | null>(null)
  const [viewRevision, setViewRevision] = useState(graphRevision)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [filters, setFilters] = useState<Record<string, string[]>>({})
  const eventId = event?.id
  const informationScroll = useRef<HTMLDivElement>(null)
  useEffect(() => { informationScroll.current?.scrollTo({ top: 0 }) }, [selectedId])
  const previousMode = useRef(mode)
  useEffect(() => {
    if (mode !== previousMode.current) {
      const target = mode === 'assistant' ? '#assistant-panel textarea' : mode === 'inspection' ? '#information-panel button' : `[aria-controls="${previousMode.current === 'assistant' ? 'assistant-panel' : 'information-panel'}"]`
      document.querySelector<HTMLElement>(target)?.focus({ preventScroll: true })
    }
    previousMode.current = mode
  }, [mode])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setError('')
    if (eventId && rootId) void getGraphView(eventId, rootId, controller.signal).then((result) => {
      if (!controller.signal.aborted) { setView(result); setViewRevision(graphRevision); setLoading(false) }
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) { setError(failure instanceof Error ? failure.message : 'Unable to load this graph.'); setLoading(false) }
    })
    return () => controller.abort()
  }, [eventId, rootId, snapshot, graphRevision, retry])
  const currentView = view?.rootId === rootId && view.nodes.some((node) => node.id === rootId && node.eventId === eventId) ? view : null
  const selected = nodes.find((node) => node.id === selectedId)
  const filterKey = `${eventId}/${rootId}`
  const displayedKey = `${view?.nodes[0]?.eventId}/${view?.rootId}`
  const { ids: visibleIds, nodes: visibleNodes, relationships: visibleEdges } = useMemo(() => visibleGraph(view, filters[displayedKey]), [view, filters, displayedKey])
  const name = (id: string): string => event && id === event.id ? event.shortName : nodes.find((node) => node.id === id)?.name ?? id
  const committedQueries = (assistant.conversation?.messages ?? []).flatMap((message) => message.queries.filter((query) => query.mode === 'write').map((query) => ({ name: `WRITE committed · ${query.purpose}`, cypher: query.query, parameters: query.parameters, rows: query.results, rowCount: query.rowCount, elapsedMs: query.durationMs, truncated: query.previewTruncated })))
  return <>
    <h1 className="sr-only">Event Graph</h1>
    <div className="workspace-toolbar">
      <div className="graph-navigation"><Button variant="ghost" className="icon-button" aria-label="Back to previous graph" disabled={path.length < 2} onClick={() => goToLevel(path.length - 2)}><ArrowLeft size={17} /></Button><nav aria-label="Graph breadcrumbs">{path.map((id, index) => <span key={id}>{index > 0 && <ChevronRight size={13} />}<button aria-current={index === path.length - 1 ? 'location' : undefined} onClick={() => goToLevel(index)} title={name(id)}>{name(id)}</button></span>)}</nav></div>
      <div className="workspace-panel-actions"><Button variant={mode === 'assistant' ? 'primary' : 'ghost'} aria-expanded={mode === 'assistant'} aria-controls="assistant-panel" onClick={mode === 'assistant' ? closePanels : openAssistant}><Sparkles size={16} />Assistant</Button><Button variant="ghost" className="icon-button" aria-label={mode === 'inspection' ? 'Close information' : 'Open information'} aria-expanded={mode === 'inspection'} aria-controls="information-panel" onClick={mode === 'inspection' ? closePanels : openInspector}>{mode === 'inspection' ? <PanelRightClose size={18} /> : <PanelRightOpen size={18} />}</Button></div>
    </div>
    <div ref={assistantWidth.workspace} style={assistantWidth.style} className="event-workspace" data-mode={mode} data-resizing={assistantWidth.dragging} onKeyDown={(key) => { if (key.key === 'Escape') closePanels() }}>
      {mode === 'assistant' && <div className="assistant-resize-handle" {...assistantWidth.handle} />}
      <section className="planning-surface" aria-label="Event Graph workspace">
        <div className="graph-toolbar">{currentView && <ConnectionFilters view={currentView} selectedIds={visibleIds} onChange={(ids) => setFilters((previous) => ({ ...previous, [filterKey]: ids }))} />}<Button variant="ghost" className="icon-button" aria-label="Reload graph" disabled={loading} onClick={() => setRetry((previous) => previous + 1)}><RefreshCw size={15} /></Button></div>
        <div className="graph-view-container" aria-busy={loading}>
          {view && <div className="graph-mounted-view" inert={!currentView}><GraphCanvas viewKey={displayedKey} focalId={view.rootId} parentIds={view.parentNodeIds} nodes={visibleNodes} relationships={visibleEdges} revision={viewRevision} selectedId={currentView ? selectedId : null} onSelect={selectNode} onExpand={expandNode} /></div>}
          {loading && <div className="graph-view-status" role="status">Reading connections…</div>}
          {error && <div className="graph-view-error" role="alert"><p>{error}</p><Button onClick={() => setRetry(retry + 1)}>Retry</Button></div>}
          {!currentView && !loading && !error && <EmptyState title="No graph to display" />}
        </div>
        <div className="graph-footer"><div className="graph-legend">{categories.filter((item) => visibleNodes.some((node) => category(node).key === item.key)).map((item) => <span key={item.key}><i className="entity-dot" style={{ background: item.color }} />{item.label}</span>)}</div><span>{currentView ? visibleNodes.length : 0} entities · {currentView ? visibleEdges.length : 0} connections</span></div>
      </section>
      <div className="workspace-dock"><aside id="information-panel" className="workspace-panel information-panel" inert={mode !== 'inspection'} aria-hidden={mode !== 'inspection'}><div ref={informationScroll} className="panel-inner">{selected ? <NodeDetailPanel key={selected.id} node={selected} /> : event && <NodeDetailPanel key={event.id} node={event} />}</div></aside><aside id="assistant-panel" className="workspace-panel assistant-panel" inert={mode !== 'assistant'} aria-hidden={mode !== 'assistant'}><div className="panel-inner"><AssistantSidebar /></div></aside></div>
    </div>
    <div className="graph-supplement"><details className="record-browser"><summary>Browse visible entities with keyboard controls ({currentView ? visibleNodes.length : 0})</summary><div className="record-grid">{currentView && visibleNodes.map((node) => <div className="record-button" key={node.id}><i className="entity-dot" style={{ background: category(node).color }} /><button className="quiet-link" onClick={() => selectNode(node.id)}><span><small>{node.kind}{node.kind === 'Activity' ? ` · ${interval(node)}` : ''}</small><strong>{node.name}</strong></span></button><Button variant="ghost" aria-label={`Explore ${node.name}`} onClick={() => expandNode(node.id)}><ArrowUpRight size={15} /></Button></div>)}</div></details><QueryInspector queries={[...committedQueries, ...(snapshot?.queries ?? []), ...(currentView?.queries ?? [])]} /></div>
  </>
}
