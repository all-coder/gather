import { useEffect, useState } from 'react'
import type { AgentInteraction, StructuredOutput } from '../../../shared/agent'
import { useWorkspace } from '../../context/WorkspaceContext'
import { Button } from '../ui'
import { CopyButton } from '../CopyButton'
import { JsonCode } from '../QueryResults'
import { formatCypher } from '../../lib/queryFormatting'
import { AssistantMarkdown } from './Markdown'
import { choiceLabel, operationalLine, slotPresentation } from '../../lib/assistantDates'

export function AssistantComponent({ output, busy, sessionId, interact, send, editEmailDraft }: { output: StructuredOutput; busy: boolean; sessionId: string | null; interact: (interaction: AgentInteraction) => void; send: (prompt: string) => void; editEmailDraft: (id: string, subject: string, body: string) => void }): React.JSX.Element {
  const { focusGraph } = useWorkspace()
  const [values, setValues] = useState<Record<string, string>>(() => output.type === 'input' ? Object.fromEntries(output.fields.map((field) => { const saved = output.submittedValues?.[field.key]; return [field.key, typeof saved === 'string' ? saved : field.value ?? ''] })) : {})
  const [selected, setSelected] = useState<string[]>(() => { const value = output.submittedValues?.selected; return Array.isArray(value) ? value : value ? [value] : [] })
  const [submitted, setSubmitted] = useState(false)
  const [visibleOptions, setVisibleOptions] = useState(6)
  const [expired, setExpired] = useState(() => !!output.expiresAt && output.expiresAt <= Date.now())
  const [subject, setSubject] = useState(output.type === 'email_draft' ? output.subject : '')
  const [body, setBody] = useState(output.type === 'email_draft' ? output.body : '')
  useEffect(() => {
    if (!output.submittedValues) return
    if (output.type === 'input') setValues(Object.fromEntries(output.fields.map((field) => { const saved = output.submittedValues?.[field.key]; return [field.key, typeof saved === 'string' ? saved : field.value ?? ''] })))
    if (output.type === 'selection') { const saved = output.submittedValues.selected; setSelected(Array.isArray(saved) ? saved : saved ? [saved] : []) }
  }, [output])
  useEffect(() => {
    if (!output.expiresAt || output.status !== 'pending') return
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, output.expiresAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [output.expiresAt, output.status])
  const stale = output.sessionId !== sessionId || expired
  const disabled = busy || submitted || stale || output.status !== 'pending'
  const submit = (action: AgentInteraction['action'], data: AgentInteraction['values'] = {}): void => {
    if (disabled || !output.sessionId) return
    setSubmitted(true)
    interact({ id: output.id, sessionId: output.sessionId, action, values: data })
  }
  const status = output.status !== 'pending' ? output.status : stale && ['selection', 'input', 'confirmation'].includes(output.type) ? 'stale' : submitted ? 'submitted' : output.status
  if ((output.type === 'selection' || output.type === 'input') && status !== 'pending') {
    const summary = output.type === 'selection'
      ? output.options.filter((option) => selected.includes(option.value)).map(choiceLabel).join(', ')
      : output.fields.filter((field) => values[field.key]).map((field) => `${field.label}: ${values[field.key]}`).join(' · ')
    return <section className="assistant-selection-summary" aria-label={output.title}><span>{status === 'submitted' ? '✓' : '•'}</span><div><strong>{output.title}</strong><p>{summary || (status === 'stale' ? 'This question has been superseded or expired.' : 'No selection recorded.')}</p></div><small className="muted">{status}</small></section>
  }
  if (output.type === 'graph_focus') return <div className="assistant-component-actions"><Button variant="ghost" disabled={busy} onClick={() => { void focusGraph(output.eventId, output.nodeId) }}>{output.title}</Button></div>
  if (output.type === 'confirmation' && status !== 'pending') return <details className="assistant-completed-proposal"><summary>Changes {status} · {output.summary.length} items</summary><ul>{[...output.summary, ...output.warnings].map((line, index) => <li key={index}>{operationalLine(line)}</li>)}</ul><details><summary>Reviewed Cypher</summary>{output.queries.map((query, index) => <div key={index}><pre className="query-code"><code>{formatCypher(query.cypher)}</code></pre><CopyButton value={query.cypher} label="Copy proposed Cypher" /><JsonCode value={query.parameters} /></div>)}</details></details>
  return <section className="assistant-component" aria-label={output.title}>
    <div className="assistant-component-title"><strong>{output.title}</strong>{['selection', 'input', 'confirmation', 'action_result'].includes(output.type) && <small className="muted" role="status">{status}</small>}</div>
    {output.notice && <p className="assistant-choice-notice muted">{output.notice}</p>}
    {output.type === 'message' && <AssistantMarkdown text={output.text} />}
    {output.type === 'selection' && <form onSubmit={(event) => { event.preventDefault(); if (selected.length) submit('submit', { selected }) }}>
      <div className="assistant-options">{output.options.slice(0, visibleOptions).map((option, index) => {
        const slot = slotPresentation(option.value), previous = slotPresentation(output.options[index - 1]?.value ?? '')
        return <div key={option.value}>{slot && slot.date !== previous?.date && <p className="assistant-slot-date">{slot.date}</p>}<label><input type={output.multiple ? 'checkbox' : 'radio'} name={output.id} value={option.value} checked={selected.includes(option.value)} disabled={disabled} onChange={(event) => setSelected(output.multiple ? event.target.checked ? [...selected, option.value] : selected.filter((value) => value !== option.value) : [option.value])} /><span>{slot?.time ?? option.label}{option.description && <small className="muted">{option.description}</small>}</span></label></div>
      })}</div>
      {visibleOptions < output.options.length && <Button type="button" variant="ghost" disabled={disabled} onClick={() => setVisibleOptions((count) => count + 6)}>Show more options ({output.options.length - visibleOptions})</Button>}
      <Button type="submit" disabled={disabled || !selected.length}>Continue</Button>
    </form>}
    {output.type === 'input' && <form className="assistant-fields" onSubmit={(event) => { event.preventDefault(); submit('submit', values) }}>
      {output.fields.map((field) => <label key={field.key}>{field.label}<input type={field.kind} value={values[field.key] ?? ''} required={field.required} maxLength={2000} disabled={disabled} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })} /></label>)}
      <Button type="submit" disabled={disabled}>Continue</Button>
    </form>}
    {output.type === 'table' && <div className="assistant-markdown-table" tabIndex={0}><table><thead><tr>{output.columns.map((column, index) => <th key={index}>{column}</th>)}</tr></thead><tbody>{output.rows.map((row, index) => <tr key={index}>{row.map((cell, i) => <td key={i}>{cell}</td>)}</tr>)}</tbody></table></div>}
    {output.type === 'confirmation' && <>
      <ul>{output.summary.map((line, index) => <li key={index}>{operationalLine(line)}</li>)}</ul>
      {!!output.warnings.length && <details open><summary>Unresolved availability and timing</summary><ul>{output.warnings.map((warning, index) => <li key={index}>{operationalLine(warning)}</li>)}</ul></details>}
      <details><summary>Proposed Cypher · awaiting approval</summary>{output.queries.map((query, index) => <div key={index}><small>{query.purpose}</small><pre className="query-code"><code>{formatCypher(query.cypher)}</code></pre><JsonCode value={query.parameters} /></div>)}</details>
      <div className="assistant-component-actions"><Button disabled={disabled} onClick={() => submit('confirm')}>Confirm changes</Button><Button variant="ghost" disabled={disabled} onClick={() => submit('cancel')}>Cancel</Button></div>
    </>}
    {output.type === 'action_result' && <ul className={output.success ? '' : 'form-error'}>{output.summary.map((line, index) => <li key={index}>{operationalLine(line)}</li>)}</ul>}
    {output.type === 'email_draft' && <div className="assistant-fields"><small className="muted">To: {output.to.join(', ') || 'Contact address not recorded'} · draft only</small><label>Subject<input value={subject} maxLength={240} onChange={(event) => { setSubject(event.target.value); editEmailDraft(output.id, event.target.value, body) }} /></label><label>Message<textarea rows={8} value={body} maxLength={16000} onChange={(event) => { setBody(event.target.value); editEmailDraft(output.id, subject, event.target.value) }} /></label><CopyButton value={`To: ${output.to.join(', ')}\nSubject: ${subject}\n\n${body}`} label="Copy email draft" /></div>}
    {output.type === 'suggested_actions' && <div className="assistant-suggestions">{output.actions.map((action) => <Button key={action.prompt} disabled={busy} onClick={() => send(action.prompt)}>{action.label}</Button>)}</div>}
  </section>
}
