import { useEffect, useRef } from 'react'
import { CircleAlert, RefreshCw } from 'lucide-react'
import { WorkspaceProvider, useWorkspace } from './context/WorkspaceContext'
import { TopNavigation } from './components/TopNavigation'
import { Button, EmptyState } from './components/ui'
import { Events } from './pages/Events'
import { Agenda } from './pages/Agenda'
import { Inbox } from './pages/Inbox'
import { EventGraph } from './pages/EventGraph'
import { Settings } from './pages/Settings'

function PageContent(): React.JSX.Element {
  const { page } = useWorkspace()
  switch (page) {
    case 'All Events': return <Events />
    case 'Event Graph': return <EventGraph />
    case 'Agenda': return <Agenda />
    case 'Inbox': return <Inbox />
    case 'Settings': return <Settings />
  }
}
function WorkspaceShell(): React.JSX.Element {
  const { snapshot, page, event, loading, error, syncError, refresh, navigate, preferences } = useWorkspace()
  const content = useRef<HTMLElement>(null)
  const globalPage = ['All Events', 'Settings'].includes(page)
  useEffect(() => { content.current?.scrollTo({ top: 0 }) }, [page, event?.id])
  return <div className="app-shell" data-density={preferences.compactTables ? 'compact' : 'comfortable'}>
    <a href="#main-content" className="skip-link">Skip to content</a>
    <div className="workspace-shell">
      <TopNavigation />
      <main ref={content} id="main-content" className="main-content" tabIndex={-1}>
        <div className={`page-container ${page === 'Event Graph' ? 'graph-page' : ''}`} key={`${page}-${event?.id}`}>
          {syncError && <div className="inline-notice" role="alert">{syncError}<Button variant="ghost" onClick={() => { void refresh() }}>Reload database</Button></div>}
          {loading ? <div className="loading-state" role="status"><RefreshCw size={24} /><h2>Opening your workspace…</h2><p>Reading the operational graph from RelateDB.</p></div>
            : error ? <div className="error-state" role="alert"><CircleAlert size={28} /><h2>We couldn’t open your workspace</h2><p>{error}</p><Button onClick={() => { void refresh() }}>Try again</Button></div>
              : snapshot ? (!event && !globalPage ? <EmptyState title="No current event" action={<Button onClick={() => navigate('All Events')}>All events</Button>} /> : <PageContent />)
                : <EmptyState title="No operational data" />}
        </div>
      </main>
    </div>
  </div>
}
export default function App(): React.JSX.Element { return <WorkspaceProvider><WorkspaceShell /></WorkspaceProvider> }
