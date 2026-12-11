import type { PlanNode } from '../../shared/schema'
import { dateLabel } from '../lib/format'

export function Availability({ node }: { node: PlanNode }): React.JSX.Element {
  const slots = [...(node.availabilitySlots ?? [])].sort((a, b) => a.startAt.localeCompare(b.startAt))
  return <div className="availability-list">
    {slots.map((slot, index) => <div className={`availability-block availability-${slot.status}`} key={`${slot.startAt}-${index}`}><span className="availability-status"><i />{slot.status}</span><strong>{dateLabel(slot.startAt.slice(0, 10))}{slot.startAt.slice(0, 10) !== slot.endAt.slice(0, 10) ? ` – ${dateLabel(slot.endAt.slice(0, 10))}` : ''}</strong><span>{slot.startAt.slice(11)}–{slot.endAt.slice(11)}</span>{slot.note && <small>{slot.note}</small>}</div>)}
    {!slots.length && <p className="availability-unknown availability-empty">Availability unknown · no structured periods recorded.</p>}
    {node.availability && <details className="availability-notes"><summary>Recorded availability notes</summary><p>{node.availability}</p></details>}
    <small className="muted">Event local time. Periods outside recorded blocks are unknown.</small>
  </div>
}
