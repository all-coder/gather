import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Inbox, Search } from 'lucide-react'
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' }
export function Button({ variant = 'secondary', className = '', ...props }: ButtonProps): React.JSX.Element {
  return <button type="button" className={`button button-${variant} ${className}`} {...props} />
}
export function Badge({ children, status = 'neutral' }: { children?: ReactNode; status?: string }): React.JSX.Element {
  return <span className={`badge badge-${status}`}><span className="status-dot" />{children ?? status.replace(/^./, (character) => character.toUpperCase())}</span>
}
export function Card({ children, className = '' }: { children: ReactNode; className?: string }): React.JSX.Element { return <section className={`card ${className}`}>{children}</section> }
export function CardHeading({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }): React.JSX.Element {
  return <div className="card-heading"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{action}</div>
}
export function PageHeader({ title, description, action }: { title: string; description: string; action?: ReactNode }): React.JSX.Element {
  return <div className="page-heading"><div><h1>{title}</h1><p>{description}</p></div>{action && <div className="page-actions">{action}</div>}</div>
}
export function SearchInput({ value, onChange, placeholder = 'Search records…' }: { value: string; onChange: (value: string) => void; placeholder?: string }): React.JSX.Element {
  return <label className="search-input"><Search size={16} aria-hidden="true" /><span className="sr-only">{placeholder}</span><input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} /></label>
}
export function Filter({ value, onChange, label, options }: { value: string; onChange: (value: string) => void; label: string; options: { value: string; label: string }[] }): React.JSX.Element {
  return <label className="filter"><span className="sr-only">{label}</span><select value={value} onChange={(event) => onChange(event.target.value)}>{options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
}
export function EmptyState({ title = 'Nothing here yet', description = 'Try a different search or filter.', action }: { title?: string; description?: string; action?: ReactNode }): React.JSX.Element {
  return <div className="empty-state"><Inbox size={24} /><h3>{title}</h3><p>{description}</p>{action}</div>
}
export function PlaceholderNote({ children }: { children: ReactNode }): React.JSX.Element { return <div className="placeholder-note">{children}</div> }
