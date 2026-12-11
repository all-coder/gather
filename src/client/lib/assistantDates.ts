// Stored schedules are event-local wall times, not UTC instants. UTC here is
// only a formatting carrier so the browser's timezone never shifts the clock.
const local = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/
export function slotPresentation(value: string): { date: string; time: string; label: string } | null {
  const [start, end] = value.split('/')
  if (!local.test(start ?? '') || !local.test(end ?? '')) return null
  const a = new Date(`${start}:00Z`), b = new Date(`${end}:00Z`)
  if (!Number.isFinite(a.getTime()) || !Number.isFinite(b.getTime())) return null
  const date = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(a)
  const clock = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' })
  const duration = (b.getTime() - a.getTime()) / 60000
  const time = `${clock.format(a).toUpperCase()} – ${start.slice(0,10) !== end.slice(0,10) ? `${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(b)} · ` : ''}${clock.format(b).toUpperCase()}`
  return { date, time, label: `${date} · ${time}${duration > 0 ? ` · ${duration} min` : ''}` }
}
export const choiceLabel = (option: { value: string; label: string }): string => slotPresentation(option.value)?.label ?? option.label

export function operationalLine(value: string): string {
  const marker = value.indexOf('; {')
  if (marker >= 0) {
    try {
      const fields = JSON.parse(value.slice(marker + 2)) as Record<string, unknown>
      const slot = typeof fields.startAt === 'string' && typeof fields.endAt === 'string' ? slotPresentation(`${fields.startAt}/${fields.endAt}`) : null
      value = `${value.slice(0, marker)}${slot ? ` · ${slot.label}` : ''}${Object.entries(fields).filter(([key]) => !slot || !['startAt','endAt'].includes(key)).map(([key, item]) => ` · ${key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()}: ${typeof item === 'object' ? JSON.stringify(item) : String(item)}`).join('')}`
    } catch { /* retain original execution text if it is not a field summary */ }
  }
  return value.replace(/(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})[–/]?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})/g, (match, start: string, end: string) => slotPresentation(`${start}/${end}`)?.label ?? match)
}
