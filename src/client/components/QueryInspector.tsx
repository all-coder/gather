import { useId, useState } from 'react'
import type { QueryTrace } from '../../shared/schema'
import { cypherTokens, formatCypher } from '../lib/queryFormatting'
import { CopyButton } from './CopyButton'
import { JsonCode, QueryResults } from './QueryResults'

type QuerySection = 'query' | 'parameters' | 'results'
const sections: QuerySection[] = ['query', 'parameters', 'results']

function QueryEntry({ query, index }: { query: QueryTrace; index: number }): React.JSX.Element {
  const [section, setSection] = useState<QuerySection>('query')
  const id = useId()
  const measured = typeof query.elapsedMs === 'number' && Number.isFinite(query.elapsedMs)
  return <details className="query-entry"><summary><span className="query-number">{String(index + 1).padStart(2, '0')}</span><strong>{query.name}</strong><span className="query-metrics">{query.rowCount} {query.rowCount === 1 ? 'row' : 'rows'}{measured ? ` · ${query.elapsedMs!.toFixed(1)} ms` : ''}</span></summary>
    <div className="query-tabs" role="tablist" aria-label={`${query.name} inspection`}>{sections.map((name, tabIndex) => <button key={name} id={`${id}-${name}`} type="button" role="tab" aria-selected={section === name} aria-controls={`${id}-panel`} tabIndex={section === name ? 0 : -1} onClick={() => setSection(name)} onKeyDown={(event) => {
      const next = event.key === 'ArrowRight' ? (tabIndex + 1) % sections.length : event.key === 'ArrowLeft' ? (tabIndex + sections.length - 1) % sections.length : event.key === 'Home' ? 0 : event.key === 'End' ? sections.length - 1 : null
      if (next === null) return
      event.preventDefault(); setSection(sections[next]); document.getElementById(`${id}-${sections[next]}`)?.focus()
    }}>{name}</button>)}</div>
    <div className="query-tab-panel" id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${section}`} tabIndex={0}>
      {section === 'query' && <><div className="query-code-heading"><span>Executed Cypher · formatted for reading</span><CopyButton value={query.cypher} label="Copy executed Cypher query" /></div><pre className="query-code"><code>{cypherTokens(formatCypher(query.cypher)).map((token, tokenIndex) => <span key={tokenIndex} className={`cypher-${token.kind}`}>{token.text}</span>)}</code></pre></>}
      {section === 'parameters' && <><p className="query-preview-note">Bound parameter names and values.</p><JsonCode value={query.parameters} /></>}
      {section === 'results' && <QueryResults rows={query.rows} rowCount={query.rowCount} truncated={query.truncated} />}
    </div>
  </details>
}

export function QueryInspector({ queries }: { queries: QueryTrace[] }): React.JSX.Element {
  return <details className="query-inspector"><summary>Inspect Cypher queries <span>{queries.length} executed statements</span></summary>
    <p>Actual backend statements and parameters. Results include the returned preview of up to 30 rows. Durations appear only when reported by RelateDB.</p>
    {!queries.length && <p>No completed query metadata for this section yet.</p>}
    {queries.map((query, index) => <QueryEntry key={`${index}-${query.name}`} query={query} index={index} />)}
  </details>
}
