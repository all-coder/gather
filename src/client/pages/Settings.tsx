import { useState } from 'react'
import { Check, HardDrive, Monitor, Moon, SlidersHorizontal, Sun } from 'lucide-react'
import { useWorkspace } from '../context/WorkspaceContext'
import { useTheme } from '../context/ThemeContext'
import { Badge, Button, Card, CardHeading, PageHeader } from '../components/ui'

export function Settings(): React.JSX.Element {
  const { preferences, savePreferences, snapshot, refresh, loading } = useWorkspace()
  const { theme, setTheme, storageUnavailable } = useTheme()
  const [draft, setDraft] = useState(preferences)
  const [feedback, setFeedback] = useState('')
  return <>
    <PageHeader title="Settings" description="Appearance, workspace preferences and your shared graph." />
    <div className="settings-layout"><Card>
      <CardHeading title="Workspace preferences" action={<SlidersHorizontal size={18} className="muted" />} />
      <div className="settings-body"><fieldset className="theme-preference"><legend>Appearance</legend><div className="theme-options">
        {([{ value: 'light', label: 'Light', icon: Sun }, { value: 'dark', label: 'Dark', icon: Moon }, { value: 'system', label: 'System', icon: Monitor }] as const).map(({ value, label, icon: Icon }) => <label key={value} className="theme-option"><input type="radio" name="appearance" value={value} checked={theme === value} onChange={() => setTheme(value)} /><span><Icon size={18} aria-hidden="true" />{label}</span></label>)}
      </div><p className="theme-help" role="status">{storageUnavailable ? 'Applied for this session. Local storage is unavailable.' : 'Changes save automatically on this device.'}</p></fieldset>
      <label className="preference-row"><span><strong>Compact lists</strong><small>Fit more agenda and record rows into your workspace.</small></span><input type="checkbox" role="switch" className="switch" checked={draft.compactTables} onChange={(change) => { setDraft({ ...draft, compactTables: change.target.checked }); setFeedback('') }} /></label>
      <label className="preference-row"><span><strong>Show planning reference</strong><small>Display the event’s stored planning reference in the top bar.</small></span><input type="checkbox" role="switch" className="switch" checked={draft.showPlanningDate} onChange={(change) => { setDraft({ ...draft, showPlanningDate: change.target.checked }); setFeedback('') }} /></label>
      <div className="settings-save"><span role="status">{feedback}</span><Button variant="primary" onClick={() => setFeedback(savePreferences(draft) ? 'Preferences saved on this device.' : 'Applied for this session. Local storage is unavailable.')}><Check size={15} />Save preferences</Button></div></div>
    </Card><Card><CardHeading title="Shared graph" action={<HardDrive size={18} className="muted" />} /><div className="settings-body"><p className="settings-description">Every view reads the same RelateDB records. Editing a person, activity or vendor updates all views that reference it.</p><div className="setting-readonly"><span>Storage</span><Badge status="confirmed">RelateDB</Badge></div><p className="text-small muted">{snapshot?.notice}</p><Button className="full-width" disabled={loading} onClick={() => { void refresh() }}>Reload workspace</Button></div></Card></div>
  </>
}
