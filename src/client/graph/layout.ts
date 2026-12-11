import type { Core, Point } from 'cytoscape'

export const graphPadding = 48
export const minimumZoom = 0.005
export const maximumZoom = 2.5

export function planningLayout(): Record<string, unknown> {
  return {
    name: 'fcose', quality: 'default', randomize: true, animate: false, fit: false,
    nodeDimensionsIncludeLabels: false, nodeSeparation: 46, nodeRepulsion: () => 8500,
    idealEdgeLength: () => 90, edgeElasticity: () => 0.35, gravity: 0.35,
    numIter: 2500, packComponents: false, tile: true
  }
}

export function placeChangedNodes(cy: Core, ids: Set<string>, rootId: string): boolean {
  const root = cy.getElementById(rootId)
  if (!root.length) return false
  const moving = new Set(ids)
  if (moving.has(rootId)) cy.nodes().forEach((node) => moving.add(node.id()))
  const anchor = root.position()
  const occupied = [{ ...anchor, radius: Number(root.data('size')) / 2 }]
  cy.nodes().forEach((node) => {
    if (node.id() !== rootId && !moving.has(node.id())) occupied.push({ ...node.position(), radius: Number(node.data('size')) / 2 })
  })
  let moved = false
  moving.forEach((id) => {
    if (id === rootId) return
    const node = cy.getElementById(id)
    if (!node.length) return
    const radius = Number(node.data('size')) / 2
    let position = node.position()
    const overlaps = (): boolean => occupied.some((other) => Math.hypot(position.x - other.x, position.y - other.y) < radius + other.radius + 40)
    for (let step = 0; overlaps() && step < 5000; step++) {
      const angle = step * 2.39996
      const distance = 240 + Math.sqrt(step) * 48
      position = { x: anchor.x + Math.cos(angle) * distance, y: anchor.y + Math.sin(angle) * distance }
      moved = true
    }
    node.position(position)
    occupied.push({ ...position, radius })
  })
  return moved
}

export function graphViewport(cy: Core, element: HTMLElement): { zoom: number; pan: Point } {
  const bounds = cy.elements().boundingBox()
  const width = Math.max(1, element.clientWidth - graphPadding * 2)
  const height = Math.max(1, element.clientHeight - graphPadding - 84)
  const zoom = Math.max(minimumZoom, Math.min(1.1, width / Math.max(bounds.w, 1), height / Math.max(bounds.h, 1)))
  return {
    zoom, pan: {
      x: element.clientWidth / 2 - (bounds.x1 + bounds.w / 2) * zoom,
      y: graphPadding + height / 2 - (bounds.y1 + bounds.h / 2) * zoom
    }
  }
}

export function viewportContainsGraph(cy: Core, element: HTMLElement): boolean {
  const bounds = cy.elements().boundingBox()
  const pan = cy.pan()
  const zoom = cy.zoom()
  return bounds.x1 * zoom + pan.x >= 24 && bounds.y1 * zoom + pan.y >= 24 &&
    (bounds.x1 + bounds.w) * zoom + pan.x <= element.clientWidth - 24 &&
    (bounds.y1 + bounds.h) * zoom + pan.y <= element.clientHeight - 70
}
