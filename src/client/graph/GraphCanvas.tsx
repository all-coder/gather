import { useCallback, useEffect, useRef, useState } from 'react'
import { Focus, Minus, Plus, RotateCcw } from 'lucide-react'
import type { Core } from 'cytoscape'
import type { PlanNode, Relationship } from '../../shared/schema'
import { useTheme } from '../context/ThemeContext'
import { Button } from '../components/ui'
import { graphElements } from './presentation'
import { graphStyles } from './styles'
import { maximumZoom, minimumZoom } from './layout'
import { GraphAnimations, reducedMotion } from './animations'

interface Props {
  viewKey: string; focalId: string; parentIds: string[]; nodes: PlanNode[]; relationships: Relationship[]
  revision: number
  selectedId: string | null; onSelect: (id: string | null) => void; onExpand: (id: string) => void
}

export function GraphCanvas(props: Props): React.JSX.Element {
  const container = useRef<HTMLDivElement>(null)
  const graph = useRef<Core | null>(null)
  const animations = useRef<GraphAnimations | null>(null)
  const latest = useRef(props)
  latest.current = props
  const lastTap = useRef({ id: '', at: 0 })
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [fontRevision, setFontRevision] = useState(0)
  const { resolvedTheme } = useTheme()
  useEffect(() => { lastTap.current = { id: '', at: 0 } }, [props.viewKey])
  const highlight = useCallback((): void => {
    const cy = graph.current
    if (!cy) return
    const { nodes, relationships, focalId } = latest.current
    const selectedId = nodes.some((node) => node.id === latest.current.selectedId) ? latest.current.selectedId : null
    const connected = new Set(selectedId ? [selectedId, focalId] : [])
    relationships.forEach((edge) => { if (edge.source === selectedId || edge.target === selectedId) { connected.add(edge.source); connected.add(edge.target) } })
    cy.batch(() => {
      cy.elements().removeClass('dimmed connected')
      cy.elements().unselect()
      nodes.forEach((node) => { if (selectedId && !connected.has(node.id)) cy.getElementById(node.id).addClass('dimmed') })
      relationships.forEach((edge) => {
        const element = cy.getElementById(edge.id)
        if (selectedId && (edge.source === selectedId || edge.target === selectedId)) element.addClass('connected')
        else if (selectedId) element.addClass('dimmed')
      })
      if (selectedId) cy.getElementById(selectedId).select()
    })
  }, [])
  useEffect(() => {
    let disposed = false
    let observer: ResizeObserver | undefined
    let instance: Core | undefined
    let controller: GraphAnimations | undefined
    void Promise.all([import('cytoscape'), import('cytoscape-fcose')]).then(([{ default: cytoscape }, { default: fcose }]) => {
      if (disposed || !container.current) return
      cytoscape.use(fcose)
      instance = cytoscape({ container: container.current, elements: [], style: graphStyles(), layout: { name: 'preset' }, minZoom: minimumZoom, maxZoom: maximumZoom, wheelSensitivity: 0.2, selectionType: 'single' })
      graph.current = instance
      controller = new GraphAnimations(instance, container.current, highlight, () => setError('The graph layout could not settle. Try Reset layout; the keyboard entity browser remains available below.'))
      animations.current = controller
      instance.on('tap', 'node', (event) => {
        const id = event.target.id()
        latest.current.onSelect(id)
        const at = performance.now()
        if (lastTap.current.id === id && at - lastTap.current.at < 340) { latest.current.onExpand(id); lastTap.current = { id: '', at: 0 } }
        else lastTap.current = { id, at }
      })
      instance.on('tap', (event) => { if (event.target === instance) latest.current.onSelect(null) })
      instance.on('mouseover', 'node', (event) => {
        event.target.addClass('hovered')
        latest.current.relationships.forEach((edge) => { if (edge.source === event.target.id() || edge.target === event.target.id()) instance?.getElementById(edge.id).addClass('hovered') })
      })
      instance.on('mouseout', 'node', (event) => { event.target.removeClass('hovered'); instance?.elements().removeClass('hovered') })
      instance.on('mouseover', 'edge', (event) => event.target.addClass('hovered'))
      instance.on('mouseout', 'edge', (event) => event.target.removeClass('hovered'))
      instance.on('grab', 'node', (event) => controller?.grabNode(event.target.id()))
      instance.on('tapstart scrollzoom', () => controller?.holdViewport())
      observer = new ResizeObserver(() => controller?.resize())
      observer.observe(container.current)
      setLoaded(true)
    }).catch(() => { if (!disposed) setError('The graph could not load. Check the Cytoscape and fCoSE packages. The keyboard entity browser remains available below.') })
    return () => { disposed = true; observer?.disconnect(); controller?.destroy(); instance?.destroy(); graph.current = null; animations.current = null }
  }, [highlight])
  useEffect(() => {
    let disposed = false
    const measured = (): void => { if (!disposed) setFontRevision((previous) => previous + 1) }
    void document.fonts.ready.then(measured)
    document.fonts.addEventListener('loadingdone', measured)
    return () => { disposed = true; document.fonts.removeEventListener('loadingdone', measured) }
  }, [])
  useEffect(() => {
    if (!loaded) return
    setError('')
    animations.current?.update({ key: props.viewKey, rootId: props.focalId, elements: graphElements(props.nodes, props.relationships, props.focalId, props.parentIds), revision: props.revision })
  }, [props.viewKey, props.focalId, props.nodes, props.relationships, props.parentIds, props.revision, loaded, fontRevision])
  useEffect(() => {
    if (!loaded) return
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    const applyStyle = (): void => { graph.current?.style(graphStyles()) }
    const applyMotion = (): void => { applyStyle(); if (reducedMotion()) animations.current?.settle() }
    applyStyle()
    preference.addEventListener('change', applyMotion)
    return () => preference.removeEventListener('change', applyMotion)
  }, [resolvedTheme, loaded])
  useEffect(highlight, [props.selectedId, props.nodes, props.relationships, loaded, highlight])
  return <div className="graph-stage">
    <div ref={container} className="graph-canvas" role="img" aria-label="Interactive event graph. Click to inspect, double-click to explore. Drag nodes or canvas; scroll to zoom. Equivalent keyboard controls are below." />
    {!loaded && <div className="graph-overlay" role={error ? 'alert' : 'status'}>{error || 'Opening the graph…'}</div>}
    {loaded && error && <div className="graph-layout-error" role="alert">{error}</div>}
    <div className="graph-controls">
      <Button className="icon-button" disabled={!loaded} aria-label="Zoom in" onClick={() => animations.current?.zoom(1.2)}><Plus size={16} /></Button>
      <Button className="icon-button" disabled={!loaded} aria-label="Zoom out" onClick={() => animations.current?.zoom(1 / 1.2)}><Minus size={16} /></Button>
      <Button className="icon-button" disabled={!loaded} aria-label="Fit graph" onClick={() => animations.current?.fit()}><Focus size={16} /></Button>
      <Button className="icon-button" disabled={!loaded} aria-label="Reset layout" onClick={() => { setError(''); animations.current?.reset() }}><RotateCcw size={16} /></Button>
    </div>
    <div className="graph-hint">Click to inspect · double-click to explore · drag to arrange</div>
  </div>
}
