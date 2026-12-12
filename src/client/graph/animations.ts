import type { Core, GraphElement, Layout, Point } from 'cytoscape'
import { graphViewport, maximumZoom, minimumZoom, placeChangedNodes, planningLayout, viewportContainsGraph } from './layout'

export const motion = { emphasis: 120, exit: 150, settle: 420, edge: 280, camera: 300, resize: 140, interaction: 250 } as const
export const reducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches
interface GraphInput { key: string; rootId: string; elements: GraphElement[]; revision: number }
interface SavedView { positions: Map<string, Point>; zoom: number; center: Point }

export class GraphAnimations {
  private readonly cy: Core
  private readonly container: HTMLElement
  private readonly onReconcile: () => void
  private readonly onError: () => void
  private readonly cache = new Map<string, SavedView>()
  private layout: Layout | null = null
  private activeKey = ''
  private input: GraphInput | null = null
  private dimensions: { width: number; height: number }

  constructor(cy: Core, container: HTMLElement, onReconcile: () => void, onError: () => void) {
    this.cy = cy; this.container = container; this.onReconcile = onReconcile; this.onError = onError
    this.dimensions = { width: container.clientWidth, height: container.clientHeight }
  }

  private remember(): void {
    if (!this.activeKey) return
    const positions = this.cache.get(this.activeKey)?.positions ?? new Map<string, Point>()
    this.cy.nodes().forEach((node) => positions.set(node.id(), { ...node.position() }))
    const zoom = this.cy.zoom()
    const pan = this.cy.pan()
    this.cache.set(this.activeKey, { positions, zoom, center: {
      x: (this.container.clientWidth / 2 - pan.x) / zoom, y: (this.container.clientHeight / 2 - pan.y) / zoom
    } })
  }

  update(input: GraphInput): void {
    const { cy } = this
    this.remember()
    this.holdViewport()
    this.layout?.stop(); this.layout = null
    cy.elements().stop(true); cy.elements().removeStyle('opacity')
    const preserveViewport = this.input?.key === input.key && this.input.revision !== input.revision
    const existingNodeIds = new Set(cy.nodes().map((node) => node.id()))
    this.input = input
    const switching = this.activeKey !== input.key
    const saved = this.cache.get(input.key)
    const desired = new Set(input.elements.map((element) => String(element.data.id)))
    const changedNodes = new Set<string>()
    let changedElements = false
    try {
      cy.batch(() => {
        cy.elements().forEach((element) => {
          if (!desired.has(element.id())) { cy.getElementById(element.id()).remove(); changedElements = true }
        })
        for (const element of input.elements) {
          const id = String(element.data.id)
          const existing = cy.getElementById(id)
          const isNode = element.data.source === undefined
          const changedEndpoints = !isNode && existing.length && (existing.data('source') !== element.data.source || existing.data('target') !== element.data.target)
          if (changedEndpoints) existing.remove()
          if (existing.length && !changedEndpoints) {
            if (isNode && existing.data('size') !== element.data.size) changedNodes.add(id)
            existing.data(element.data)
          } else {
            cy.add([{ ...element, position: isNode ? saved?.positions.get(id) : undefined }])
            changedElements = true
            if (isNode) changedNodes.add(id)
          }
          const current = cy.getElementById(id)
          current.removeClass('focal hierarchy-parent primary opening hovered')
          if (element.classes) current.addClass(element.classes)
          if (switching && isNode) {
            const position = saved?.positions.get(id)
            if (position) current.position(position)
            changedNodes.add(id)
          }
        }
      })
      this.onReconcile()
      if (switching && !saved) {
        this.layout = cy.layout(planningLayout())
        this.layout.run()
      } else placeChangedNodes(cy, preserveViewport ? new Set([...changedNodes].filter((id) => !existingNodeIds.has(id))) : changedNodes, input.rootId)
      this.activeKey = input.key
      if (switching && saved) {
        cy.zoom(saved.zoom)
        cy.pan({ x: this.container.clientWidth / 2 - saved.center.x * saved.zoom, y: this.container.clientHeight / 2 - saved.center.y * saved.zoom })
        if (!viewportContainsGraph(cy, this.container)) this.fit()
      } else if (switching || !preserveViewport && (changedElements || changedNodes.size)) this.fit()
      this.remember()
    } catch {
      this.layout?.stop(); this.layout = null
      this.onError()
    }
  }

  private camera(zoom: number, pan: Point): void {
    this.cy.stop(true)
    this.cy.zoom(zoom); this.cy.pan(pan)
  }

  fit(): void {
    if (!this.cy.nodes().length) return
    const { zoom, pan } = graphViewport(this.cy, this.container)
    this.camera(zoom, pan)
  }

  zoom(factor: number): void {
    const next = Math.max(minimumZoom, Math.min(maximumZoom, this.cy.zoom() * factor))
    const ratio = next / this.cy.zoom()
    const pan = this.cy.pan()
    this.camera(next, {
      x: this.container.clientWidth / 2 - (this.container.clientWidth / 2 - pan.x) * ratio,
      y: this.container.clientHeight / 2 - (this.container.clientHeight / 2 - pan.y) * ratio
    })
  }

  holdViewport(): void { this.cy.stop(true) }

  grabNode(id: string): void {
    const node = this.cy.getElementById(id)
    node.stop(true); node.removeStyle('opacity')
  }

  resize(): void {
    const next = { width: this.container.clientWidth, height: this.container.clientHeight }
    if (!next.width || !next.height) return
    this.cy.resize()
    if (next.width === this.dimensions.width && next.height === this.dimensions.height) return
    const pan = this.cy.pan()
    this.cy.pan({ x: pan.x + (next.width - this.dimensions.width) / 2, y: pan.y + (next.height - this.dimensions.height) / 2 })
    this.dimensions = next
  }

  reset(): void {
    if (!this.input) return
    this.holdViewport()
    this.layout?.stop(); this.layout = null
    try {
      this.layout = this.cy.layout(planningLayout())
      this.layout.run()
      this.fit(); this.remember()
    } catch { this.layout?.stop(); this.layout = null; this.onError() }
  }

  settle(): void { if (this.input) this.update(this.input) }
  destroy(): void { this.layout?.stop(); this.holdViewport(); this.cy.elements().stop(true); this.cache.clear() }
}
