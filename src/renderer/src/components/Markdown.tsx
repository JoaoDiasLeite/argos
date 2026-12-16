import { useRef, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import { useT } from '../i18n'
import { useConfirmed } from '../hooks/useConfirmed'
import Confirmed from './Confirmed'
import './Markdown.css'

/** A fenced code block wrapped with a copy button. */
function CodeBlock({ children }: { children?: ReactNode }) {
  const t = useT()
  const ref = useRef<HTMLPreElement>(null)
  const [copied, confirm] = useConfirmed()

  const copy = () => {
    const text = ref.current?.textContent ?? ''
    if (!text) return
    navigator.clipboard.writeText(text).then(
      () => confirm(),
      () => {}
    )
  }

  return (
    <div className="md-code-block">
      <button className="md-code-copy" onClick={copy} title={t('editor.markdown.copyCode')}>
        {copied ? (
          <Confirmed>{t('editor.markdown.copied')}</Confirmed>
        ) : (
          <>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
            {t('common.copy')}
          </>
        )}
      </button>
      <pre ref={ref}>{children}</pre>
    </div>
  )
}

interface Props {
  content: string
}

export default function Markdown({ content }: Props) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, { detect: true, ignoreMissing: true }]]}
        components={{
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          // Open links in the user's browser, not inside the Electron window.
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(e) => {
                e.preventDefault()
                if (href) window.open(href, '_blank')
              }}
            >
              {children}
            </a>
          )
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
}
