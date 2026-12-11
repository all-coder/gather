import { useMemo } from 'react'
import { decodedResult, jsonText, resultSummary } from '../lib/queryFormatting'

export function JsonCode({ value }: { value: unknown }): React.JSX.Element {
  const parts = jsonText(value).split(/("(?:\\.|[^"\\])*"\s*:|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g)
  return <pre className="query-code"><code>{parts.map((part, index) => <span key={index} className={/^".*:\s*$/.test(part) ? 'json-key' : part.startsWith('"') ? 'json-string' : /^(?:true|false|null|-?\d)/.test(part) ? 'json-literal' : undefined}>{part}</span>)}</code></pre>
}

function ResultValue({ value, label, depth = 0 }: { value: unknown; label: string; depth?: number }): React.JSX.Element {
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
    return <details className="result-record"><summary><strong>{label}</strong><span>{resultSummary(value)}</span><small>{entries.length} {Array.isArray(value) ? 'items' : 'fields'}</small></summary>{depth >= 5 ? <JsonCode value={value} /> : <dl className="result-fields">{entries.map(([key, item]) => <div key={key}><dt>{key}</dt><dd>{item !== null && typeof item === 'object' ? <ResultValue value={item} label={Array.isArray(item) ? 'Array' : 'Object'} depth={depth + 1} /> : <span className={`result-scalar ${typeof item === 'string' ? 'json-string' : 'json-literal'}`}>{typeof item === 'string' ? item : jsonText(item)}</span>}</dd></div>)}</dl>}</details>
  }
  return <span className="result-scalar">{jsonText(value)}</span>
}

export function QueryResults({ rows, rowCount, truncated }: { rows: Record<string, unknown>[]; rowCount: number; truncated: boolean }): React.JSX.Element {
  const decoded = useMemo(() => rows.map((row) => decodedResult(row)), [rows])
  return <div className="query-results">
    <p className="query-preview-note">{rows.length ? `${rows.length} of ${rowCount} returned rows available${truncated ? ' · preview truncated by the backend' : ''}. Expand a record to inspect its fields.` : 'No rows returned.'}</p>
    <div className="result-list">{decoded.map((row, index) => <ResultValue key={index} label={`Row ${index + 1}`} value={row} />)}</div>
    <details className="raw-results"><summary>Raw returned preview</summary><p>Original transport values, including serialized payload strings.</p><JsonCode value={rows} /></details>
  </div>
}
