import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Code2, Send, X } from 'lucide-react'

export interface CodeSnippetModalProps {
  open: boolean
  sending: boolean
  onClose: () => void
  onSendCode: (formattedMessage: string) => Promise<void>
}

const LANGUAGE_OPTIONS = [
  { value: 'typescript', label: 'TypeScript' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'python', label: 'Python' },
  { value: 'bash', label: 'Bash / Shell' },
  { value: 'json', label: 'JSON' },
  { value: 'html', label: 'HTML' },
  { value: 'css', label: 'CSS' },
  { value: 'sql', label: 'SQL' },
  { value: 'go', label: 'Go' },
  { value: 'rust', label: 'Rust' },
  { value: 'java', label: 'Java' },
  { value: 'cpp', label: 'C / C++' },
  { value: 'yaml', label: 'YAML' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'text', label: 'Plain Text' },
] as const

function CodeSnippetModalContent({
  sending,
  onClose,
  onSendCode,
}: Omit<CodeSnippetModalProps, 'open'>) {
  const [language, setLanguage] = useState<string>('typescript')
  const [caption, setCaption] = useState('')
  const [code, setCode] = useState('')
  const [errorText, setErrorText] = useState<string | null>(null)

  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && !sending) {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [sending, onClose])

  const lineCount = code ? code.split(/\r?\n/).length : 0

  async function submitSnippet() {
    if (!code.trim()) {
      setErrorText('请输入要发送的代码内容')
      return
    }
    const sanitizedCode = code.replace(/```/g, '`\u200b``')
    const fenced = `\`\`\`${language}\n${sanitizedCode}\n\`\`\``
    const payload = caption.trim() ? `${caption.trim()}\n${fenced}` : fenced

    setErrorText(null)
    try {
      await onSendCode(payload)
      setCaption('')
      setCode('')
      onClose()
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err))
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault()
    void submitSnippet()
  }

  function handleTextareaKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Tab') {
      e.preventDefault()
      const target = e.currentTarget
      const start = target.selectionStart
      const end = target.selectionEnd
      const next = `${code.slice(0, start)}  ${code.slice(end)}`
      setCode(next)
      requestAnimationFrame(() => {
        target.selectionStart = start + 2
        target.selectionEnd = start + 2
      })
      return
    }

    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault()
      if (!sending) {
        void submitSnippet()
      }
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!sending) onClose()
      }}
    >
      <div
        className="w-full max-w-2xl overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-black/10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-neutral-100 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-50 text-sky-600">
              <Code2 className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-neutral-900">发送代码片段</h2>
              <p className="text-[11px] text-neutral-500">
                将以带行号与一键复制按钮的代码卡片形式广播到群聊
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={sending}
            onClick={onClose}
            className="rounded-lg p-1.5 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600"
            aria-label="关闭代码弹窗"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleFormSubmit} className="space-y-3.5 p-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-neutral-700">语言类型</label>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-xs text-neutral-800 outline-none focus:border-[#07c160]"
              >
                {LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-medium text-neutral-700">
                附带说明（可选）
              </label>
              <input
                type="text"
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                placeholder="例如：更新后的 Nginx 反向代理配置"
                maxLength={120}
                className="w-full rounded-xl border border-neutral-200 px-3 py-2 text-xs text-neutral-900 outline-none focus:border-[#07c160]"
              />
            </div>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-xs">
              <label className="font-medium text-neutral-700">代码内容</label>
              <span className="font-mono text-[11px] text-neutral-400">
                {lineCount} 行 · 支持 Tab 缩进
              </span>
            </div>
            <textarea
              rows={11}
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={handleTextareaKeyDown}
              placeholder="在此粘贴或编写代码..."
              className="w-full rounded-xl border border-neutral-800 bg-[#1e1f22] p-3 font-mono text-xs leading-relaxed text-neutral-100 placeholder:text-neutral-500 outline-none focus:border-[#07c160]"
            />
          </div>

          {errorText && (
            <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {errorText}
            </p>
          )}

          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] text-neutral-400">Ctrl / Cmd + Enter 快捷发送</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={sending}
                onClick={onClose}
                className="rounded-xl border border-neutral-200 px-4 py-2 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={sending || !code.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#07c160] px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#06ad56] disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {sending ? '发送中...' : '发送代码'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}

export function CodeSnippetModal({ open, ...props }: CodeSnippetModalProps) {
  if (!open) return null
  return <CodeSnippetModalContent {...props} />
}
