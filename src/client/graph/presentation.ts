import type { GraphElement } from 'cytoscape'
import type { PlanNode, Relationship } from '../../shared/schema'
import { interval } from '../lib/planning'
import { dateLabel } from '../lib/format'

export const categories = [
  { key: 'event', label: 'Event', color: '#EA580C' },
  { key: 'department', label: 'Department', color: '#475569' },
  { key: 'activity', label: 'Activity', color: '#2563EB' },
  { key: 'coordinator', label: 'Coordinator', color: '#4338CA' },
  { key: 'manager', label: 'Manager', color: '#7C3AED' },
  { key: 'personnel', label: 'Personnel', color: '#0F766E' },
  { key: 'vendor', label: 'Vendor', color: '#A16207' },
  { key: 'support', label: 'Task / resource', color: '#64748B' }
] as const
export function category(node: PlanNode): typeof categories[number] {
  const key = node.kind === 'Person' ? node.personType === 'coordinator' ? 'coordinator' : node.personType === 'manager' ? 'manager' : 'personnel'
    : node.kind === 'Event' ? 'event' : node.kind === 'Department' ? 'department'
      : node.kind === 'Activity' ? 'activity' : node.kind === 'Vendor' ? 'vendor' : 'support'
  return categories.find((item) => item.key === key)!
}
export function entityRole(node: PlanNode): string {
  const role = node.kind === 'Person' ? node.personType ?? 'personnel' : node.kind
  return role.charAt(0).toUpperCase() + role.slice(1)
}
function wrap(text: string, width: number, measure: (value: string) => number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.trim().split(/\s+/)) {
    if (line && measure(`${line} ${word}`) <= width) { line += ` ${word}`; continue }
    if (line) { lines.push(line); line = '' }
    for (const character of word) {
      if (line && measure(line + character) > width) { lines.push(line); line = '' }
      line += character
    }
  }
  if (line) lines.push(line)
  return lines
}
export function graphElements(nodes: PlanNode[], relationships: Relationship[], rootId: string, parentIds: string[]): GraphElement[] {
  const context = document.createElement('canvas').getContext('2d')
  const family = getComputedStyle(document.documentElement).getPropertyValue('--font-family').trim()
  return [
    ...nodes.map((node): GraphElement => {
      const fontSize = node.kind === 'Event' ? 20 : 18
      if (context) context.font = `600 ${fontSize}px ${family}`
      const measure = (value: string): number => context?.measureText(value).width ?? value.length * fontSize * 0.65
      const textWidth = node.kind === 'Event' ? 190 : node.kind === 'Activity' ? 176 : 152
      const lines = wrap(node.name, textWidth, measure)
      if (node.kind === 'Activity') lines.push(dateLabel(node.startAt!.slice(0, 10)), interval(node))
      if (node.kind === 'Person' || node.kind === 'Vendor') lines.push(`(${entityRole(node)})`)
      if (node.id === rootId) lines.unshift('Current focus')
      else if (parentIds.includes(node.id)) lines.unshift('Parent')
      const width = Math.max(...lines.map(measure))
      const height = lines.length * fontSize * 1.3
      const minimum = node.kind === 'Event' ? 212 : node.kind === 'Department' ? 164 : node.kind === 'Activity' ? 184 : 152
      const size = Math.ceil(Math.max(minimum + (node.id === rootId ? 24 : 0), Math.hypot(width, height) + 42))
      // retain the measured circle dimensions without displaying the focal caption
      if (node.id === rootId) lines.shift()
      const group = category(node)
      return { classes: node.id === rootId ? 'focal' : parentIds.includes(node.id) ? 'hierarchy-parent' : '', data: { id: node.id, kind: node.kind, label: lines.join('\n'), color: group.color, textColor: node.kind === 'Event' ? '#111111' : '#FFFFFF', size, fontSize, textWidth: width + 4 } }
    }),
    ...relationships.map((edge): GraphElement => ({ classes: edge.source === rootId || edge.target === rootId ? 'primary' : '', data: { id: edge.id, source: edge.source, target: edge.target, type: edge.type, label: edge.label, shortLabel: edge.type.toLowerCase().replaceAll('_', ' ') } }))
  ]
}
