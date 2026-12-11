import { memo } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

const markdownComponents: Components = {
  pre: ({ children }) => <pre tabIndex={0} role="region" aria-label="Code block">{children}</pre>,
  table: ({ children }) => <div className="assistant-markdown-table" tabIndex={0} role="region" aria-label="Response table"><table>{children}</table></div>
}
export const AssistantMarkdown = memo(function AssistantMarkdown({ text }: { text: string }): React.JSX.Element {
  return <div className="assistant-markdown"><Markdown remarkPlugins={[remarkGfm]} components={markdownComponents} skipHtml disallowedElements={['img']}>{text}</Markdown></div>
})
