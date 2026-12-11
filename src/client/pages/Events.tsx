import { useState, type FormEvent } from 'react'
import { ArrowUpRight, CalendarDays, Plus } from 'lucide-react'
import { useWorkspace } from '../context/WorkspaceContext'
import { Badge, Button, Card, EmptyState, PageHeader, SearchInput } from '../components/ui'
import { dateLabel, initials, matches } from '../lib/format'
import { createEvent } from '../lib/api'
export function Events(): React.JSX.Element {
  const { snapshot, selectEvent, acceptSnapshot } = useWorkspace()
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const events = snapshot?.data.events.filter((item) => matches(query, item.name, item.description)) ?? []
  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setSaving(true); setError('')
    try {
      const result = await createEvent({ name: String(fields.get('name')), startDate: String(fields.get('startDate')), endDate: String(fields.get('endDate')), description: String(fields.get('description')) })
      acceptSnapshot(result, true)
      setCreating(false)
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Unable to create event.') } finally { setSaving(false) }
  }
  return <>
    <PageHeader title="All events" description="Bring your next gathering into focus." action={<Button variant="primary" onClick={() => setCreating(!creating)}><Plus size={16} />Create event</Button>} />
    {creating && <Card className="create-form"><form onSubmit={(event) => { void submit(event) }}>
      <h2>A new gathering</h2><label className="form-field">Event name<input name="name" required maxLength={180} autoFocus /></label>
      <div className="form-grid"><label className="form-field">Start date<input type="date" name="startDate" required /></label><label className="form-field">End date<input type="date" name="endDate" required /></label></div>
      <label className="form-field">Description<textarea name="description" maxLength={6000} /></label>
      {error && <p role="alert" className="form-error">{error}</p>}<div className="form-actions"><Button disabled={saving} onClick={() => setCreating(false)}>Cancel</Button><Button type="submit" variant="primary" disabled={saving}>{saving ? 'Creating…' : 'Create event'}</Button></div>
    </form></Card>}
    <div className="toolbar"><SearchInput value={query} onChange={setQuery} placeholder="Find an event…" /><span className="muted text-small">{events.length} events</span></div>
    <div className="event-grid">{events.map((event) => <Card key={event.id} className="event-card"><div className="event-card-top"><span className="event-card-monogram">{initials(event.shortName)}</span><Badge status={event.status} /></div><h2>{event.shortName}</h2><p>{event.description}</p><div className="event-card-details"><CalendarDays size={15} />{dateLabel(event.startDate, true)}</div><Button className="full-width" onClick={() => selectEvent(event.id)}>Open Event Graph<ArrowUpRight size={15} /></Button></Card>)}</div>
    {!events.length && <EmptyState title="No matching events" description="Create an event or try a different search." />}
  </>
}
