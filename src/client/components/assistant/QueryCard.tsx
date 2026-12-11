import type { AssistantQuery, AssistantQueryFailure } from '../../../shared/assistant'
import { cypherTokens, formatCypher } from '../../lib/queryFormatting'
import { CopyButton } from '../CopyButton'
import { JsonCode, QueryResults } from '../QueryResults'

export function AssistantQueryCard({ query }: { query: AssistantQuery }): React.JSX.Element {
  return <details className="query-entry assistant-query" data-mode={query.mode ?? 'read'}><summary><strong>{query.mode === 'write' ? 'Write · ' : 'Read · '}{query.purpose}</strong><span className="query-metrics">{query.rowCount} rows · {query.durationMs.toFixed(1)} ms</span></summary>
    <div className="query-tab-panel"><div className="query-code-heading"><span>Executed Cypher · {query.mode === 'write' ? 'write committed' : 'read'}</span><CopyButton value={query.query} label="Copy executed Cypher" /></div>
      <pre className="query-code"><code>{cypherTokens(formatCypher(query.query)).map((token, index) => <span key={index} className={`cypher-${token.kind}`}>{token.text}</span>)}</code></pre>
      <details className="assistant-query-section"><summary>Parameters</summary><JsonCode value={query.parameters} /></details>
      <details className="assistant-query-section"><summary>Results</summary><QueryResults rows={query.results} rowCount={query.rowCount} truncated={query.previewTruncated} />{query.limited && <p className="query-preview-note">Query limit reached. More records may exist.</p>}</details>
    </div>
  </details>
}

export function AssistantQueryFailureCard({ query }: { query: AssistantQueryFailure }): React.JSX.Element {
  return <details className="query-entry assistant-query"><summary><strong>{query.purpose}</strong><span className="query-metrics">{query.mode === 'write' ? query.state === 'rejected' ? 'Proposed write rejected' : 'Write operation failed' : 'Read could not complete'}</span></summary><div className="query-tab-panel">
    <p className="form-error">{query.message}</p><pre className="query-code"><code>{formatCypher(query.query)}</code></pre><CopyButton value={query.query} label="Copy attempted Cypher" />
    <details className="assistant-query-section"><summary>Parameters</summary><JsonCode value={query.parameters} /></details>
  </div></details>
}
