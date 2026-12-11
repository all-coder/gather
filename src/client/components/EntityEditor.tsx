import { useState, type FormEvent } from 'react'
import { Plus, X } from 'lucide-react'
import { statuses, type PatchNodeInput, type PlanNode } from '../../shared/schema'
import { useWorkspace } from '../context/WorkspaceContext'
import { updateNode } from '../lib/api'
import { Button } from './ui'

export function EntityEditor({ record, onClose, onReload }: { record: PlanNode; onClose: () => void; onReload: () => void }): React.JSX.Element {
  const { acceptSnapshot } = useWorkspace()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [slots, setSlots] = useState(record.availabilitySlots ?? [])
  const changeSlot = (index: number, patch: Partial<typeof slots[number]>): void => setSlots((previous) => previous.map((slot, position) => position === index ? { ...slot, ...patch } : slot))
  const submit = async (change: FormEvent<HTMLFormElement>): Promise<void> => {
    change.preventDefault()
    const values = new FormData(change.currentTarget)
    const text = (key: string): string => String(values.get(key) ?? '').trim()
    const patch: PatchNodeInput = {
      revision: record.revision, name: text('name'), status: text('status') as PlanNode['status'], description: text('description'),
      startAt: ['Activity', 'Task'].includes(record.kind) ? text('startAt') || null : record.startAt ?? null,
      endAt: ['Activity', 'Task'].includes(record.kind) ? text('endAt') || null : record.endAt ?? null, dueAt: text('dueAt') || null,
      role: String(values.get('role') ?? record.role ?? ''), responsibilities: text('responsibilities'),
      ...(['Person', 'Vendor'].includes(record.kind) ? { email: text('email'), phone: text('phone'), availabilitySlots: slots, availability: text('availability') } : {}),
      ...(record.kind === 'Vendor' ? { services: text('services') } : {}),
      ...(record.kind === 'Activity' ? { requirements: text('requirements') } : {})
    }
    setSaving(true); setError('')
    try { acceptSnapshot(await updateNode(record.eventId, record.id, patch)); onClose() }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Unable to save this record.') }
    finally { setSaving(false) }
  }
  return <form onSubmit={(change) => { void submit(change) }} onKeyDown={(key) => { if (key.key === 'Escape') { key.stopPropagation(); if (!saving) onClose() } }}>
    <fieldset disabled={saving} className="edit-fields">
      <label className="form-field">Name<input name="name" defaultValue={record.name} required maxLength={180} /></label>
      <label className="form-field">Status<select name="status" defaultValue={record.status}>{statuses.map((status) => <option key={status} value={status}>{status}</option>)}</select></label>
      <label className="form-field">Description<textarea name="description" defaultValue={record.description} maxLength={6000} /></label>
      {['Person', 'Activity'].includes(record.kind) && <label className="form-field">Role / activity type<input name="role" defaultValue={record.role} maxLength={180} /></label>}
      {['Person', 'Vendor'].includes(record.kind) && <>
        <label className="form-field">Email<input type="email" name="email" defaultValue={record.email} maxLength={254} /></label>
        <label className="form-field">Phone<input name="phone" defaultValue={record.phone} maxLength={80} /></label>
        <div className="availability-editor"><h3>Availability periods</h3>{slots.map((slot, index) => <div className="availability-edit-row" key={index}>
          <label>Start<input type="datetime-local" required value={slot.startAt} onChange={(change) => changeSlot(index, { startAt: change.target.value })} /></label>
          <label>End<input type="datetime-local" required min={slot.startAt} value={slot.endAt} onChange={(change) => changeSlot(index, { endAt: change.target.value })} /></label>
          <label>Status<select value={slot.status} onChange={(change) => changeSlot(index, { status: change.target.value as typeof slot.status })}><option value="available">Available</option><option value="unavailable">Unavailable</option><option value="unknown">Unknown</option></select></label>
          <label>Note<input value={slot.note ?? ''} maxLength={200} onChange={(change) => changeSlot(index, { note: change.target.value })} /></label>
          <Button variant="ghost" className="icon-button" aria-label={`Remove period ${index + 1}`} onClick={() => setSlots(slots.filter((_, position) => position !== index))}><X size={14} /></Button>
        </div>)}<Button disabled={slots.length >= 60} onClick={() => setSlots([...slots, { startAt: '', endAt: '', status: 'unknown' }])}><Plus size={14} />Add period</Button></div>
        <label className="form-field">Availability notes<textarea name="availability" defaultValue={record.availability} maxLength={1000} /></label>
      </>}
      {record.kind === 'Vendor' && <label className="form-field">Services<textarea name="services" defaultValue={record.services} maxLength={1500} /></label>}
      {record.kind === 'Activity' && <label className="form-field">Requirements<textarea name="requirements" defaultValue={record.requirements} maxLength={2000} /></label>}
      <label className="form-field">Responsibilities<textarea name="responsibilities" defaultValue={record.responsibilities} maxLength={2000} /></label>
      {['Activity', 'Task'].includes(record.kind) && <>
        <label className="form-field">Scheduled start<input type="datetime-local" name="startAt" defaultValue={record.startAt} required={record.kind === 'Activity'} /></label>
        <label className="form-field">Scheduled end<input type="datetime-local" name="endAt" defaultValue={record.endAt} required={record.kind === 'Activity'} /></label>
      </>}
      <label className="form-field">Deadline<input type="datetime-local" name="dueAt" defaultValue={record.dueAt} /></label>
    </fieldset>{error && <div className="form-error" role="alert">{error}<Button variant="ghost" disabled={saving} onClick={onReload}>Reload record</Button></div>}<div className="form-actions"><Button disabled={saving} onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</Button></div><p className="page-footnote">Changes update this entity everywhere it appears.</p>
  </form>
}
