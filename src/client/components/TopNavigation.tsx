import { CalendarDays, ChevronsUpDown, Inbox, ListTodo, Network, Settings, type LucideIcon } from 'lucide-react'
import { useWorkspace } from '../context/WorkspaceContext'
import type { Page } from '../types/navigation'
import { ThemeToggle } from './ThemeToggle'

export function TopNavigation(): React.JSX.Element {
  const { page, navigate, event, snapshot, selectEvent, preferences } = useWorkspace()
  const unread = snapshot?.data.nodes.filter((node) => node.kind === 'Message' && node.unread).length ?? 0
  const item = (label: Page, Icon: LucideIcon): React.JSX.Element => <button className={`topnav-link ${page === label ? 'active' : ''}`} aria-label={label} title={label} aria-current={page === label ? 'page' : undefined} onClick={() => navigate(label)}>
    <Icon size={16} /><span>{label}</span>{label === 'Inbox' && unread > 0 && <span className="nav-count">{unread}</span>}
  </button>
  return <header className="topbar">
    <button className="brand" onClick={() => navigate('All Events')} aria-label="Gather home"><img src="/gather-icon.svg" width={25} height={25} className="brand-icon" alt="" /><span>Gather<span className="brand-period">.</span></span></button>
    <nav className="top-navigation" aria-label="Main navigation">
      {item('All Events', CalendarDays)}
      <label className="event-selector"><span className="sr-only">Current event</span><select value={event?.id ?? ''} onChange={(change) => selectEvent(change.target.value)} disabled={!snapshot?.data.events.length}>
        {!snapshot?.data.events.length && <option value="">No events</option>}{snapshot?.data.events.map((record) => <option key={record.id} value={record.id}>{record.shortName}</option>)}
      </select><ChevronsUpDown size={13} aria-hidden="true" /></label>
      {item('Event Graph', Network)}{item('Agenda', ListTodo)}{item('Inbox', Inbox)}
    </nav>
    <div className="topbar-actions">
      {preferences.showPlanningDate && event && <span className="planning-date" title="Stored event planning reference">{event.referenceAt.replace('T', ' · ')}</span>}
      <ThemeToggle />{item('Settings', Settings)}
    </div>
  </header>
}
