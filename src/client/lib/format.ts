export function dateLabel(value: string, withYear = false): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' as const } : {}), timeZone: 'UTC'
  }).format(new Date(`${value}T12:00:00Z`))
}

export function initials(name: string): string {
  return name.replace(/^Dr\. /, '').split(' ').slice(0, 2).map((part) => part[0]).join('')
}

export function matches(query: string, ...values: (string | undefined)[]): boolean {
  return values.join(' ').toLowerCase().includes(query.trim().toLowerCase())
}

