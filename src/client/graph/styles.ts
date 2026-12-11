import type { GraphStyle } from 'cytoscape'
import { motion, reducedMotion } from './animations'
export function graphStyles(): GraphStyle[] {
  const css = getComputedStyle(document.documentElement)
  const token = (name: string): string => css.getPropertyValue(name).trim()
  return [
    { selector: 'node', style: {
      shape: 'ellipse', width: 'data(size)', height: 'data(size)', label: 'data(label)',
      'background-color': 'data(color)', color: 'data(textColor)',
      'border-width': 3, 'border-color': token('--graph-background'),
      'font-family': token('--font-family'), 'font-size': 'data(fontSize)', 'font-weight': 600,
      'text-valign': 'center', 'text-halign': 'center', 'text-wrap': 'wrap',
      'text-max-width': 'data(textWidth)', 'line-height': 1.3, 'text-margin-y': 0,
      'overlay-opacity': 0, 'text-events': 'no',
      'transition-property': 'border-width, border-color, opacity, underlay-opacity', 'transition-duration': reducedMotion() ? 0 : motion.interaction,
      'underlay-color': token('--accent-strong'), 'underlay-opacity': 0, 'underlay-padding': 12
    } },
    { selector: 'edge', style: {
      width: 1.6, 'line-color': token('--graph-edge'), 'target-arrow-color': token('--graph-edge'),
      'target-arrow-shape': 'triangle', 'arrow-scale': 0.9, 'curve-style': 'bezier', opacity: 0.82,
      label: '', 'font-family': token('--font-family'), 'font-size': 18, 'font-weight': 500, color: token('--text-primary'),
      'text-wrap': 'wrap', 'text-max-width': 210, 'text-rotation': 'none',
      'text-background-color': token('--graph-background'), 'text-background-opacity': 1, 'text-background-padding': '6px', 'text-background-shape': 'roundrectangle',
      'overlay-opacity': 0, 'transition-property': 'opacity, width, line-color, target-arrow-color',
      'transition-duration': reducedMotion() ? 0 : motion.interaction
    } },
    { selector: 'edge.primary', style: { label: 'data(shortLabel)' } },
    { selector: 'edge[type = "CONTAINS"]', style: { 'target-arrow-shape': 'none', width: 1.5 } },
    { selector: 'edge[type = "COORDINATES_WITH"]', style: { 'line-style': 'dashed', 'target-arrow-shape': 'none' } },
    { selector: 'node.dimmed, edge.dimmed', style: { opacity: 0.4, 'text-opacity': 0.65 } },
    { selector: 'node.hierarchy-parent', style: { 'border-style': 'dashed' } },
    { selector: 'node.hovered', style: { opacity: 1, 'text-opacity': 1, 'border-width': 5, 'border-color': token('--accent-strong'), 'underlay-opacity': 0.16 } },
    { selector: 'edge.connected, edge.hovered, edge:selected', style: { label: 'data(label)', opacity: 1, 'text-opacity': 1, width: 2, 'line-color': token('--accent-strong'), 'target-arrow-color': token('--accent-strong') } },
    { selector: 'node:selected', style: { 'border-width': 5, 'border-color': token('--text-primary'), 'underlay-opacity': 0.18 } },
    { selector: 'node.opening', style: { 'border-width': 8, 'border-color': token('--accent-strong'), 'underlay-opacity': 0.3, 'transition-duration': reducedMotion() ? 0 : motion.emphasis } },
    { selector: 'node.focal', style: { opacity: 1, 'text-opacity': 1, 'underlay-opacity': 0, 'outline-width': 1, 'outline-style': 'solid', 'outline-color': token('--accent-strong'), 'outline-opacity': 0.55, 'outline-offset': 2 } }
  ]
}
