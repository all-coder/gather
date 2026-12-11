import type { PlanNode } from '../../shared/schema'
export function when(value?: string | null): string {
  if (!value) return 'Not recorded'
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(new Date(`${value}:00Z`))
}
export function interval(node: PlanNode): string {
  return node.startAt && node.endAt ? `${node.startAt.slice(11)}–${node.endAt.slice(11)}` : when(node.dueAt)
}
export const kindLabel = (kind: string): string => kind
