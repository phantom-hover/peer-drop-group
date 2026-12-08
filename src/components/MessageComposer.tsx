import {
  useEffect,
  useRef,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import { Code2, FileUp, FolderUp, HardDrive, Loader2, Send } from 'lucide-react'

export interface MessageComposerProps {
  disabled: boolean
  sending: boolean
  sharingFiles: boolean
  fsAccessSupported: boolean
  draft: string
  onDraftChange: (value: string) => void
  onSend: () => void
  onSelectFiles: (files: FileList | File[]) => void
  onOpenCodeModal: () => void
}

export function MessageComposer({
  disabled,
  sending,
  sharingFiles,
  fsAccessSupported,
  draft,
  onDraftChange,
  onSend,
  onSelectFiles,
  onOpenCodeModal,
}: MessageComposerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const folderInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    const folderInput = folderInputRef.current
    if (!folderInput) return
    folderInput.setAttribute('webkitdirectory', '')
    folderInput.setAttribute('directory', '')
  }, [])

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!disabled && !sending && draft.trim()) {
      onSend()
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      if (!disabled && !sending && draft.trim()) {
        onSend()
      }
    }
  }

  function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    if (disabled || sharingFiles) return
    const files = Array.from(e.clipboardData.files ?? [])
    if (files.length > 0) {
      e.preventDefault()
      onSelectFiles(files)
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="shrink-0 border-t border-neutral-200/90 bg-white px-4 pt-2.5 pb-3"
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onSelectFiles(e.target.files)
          }
          e.target.value = ''
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onSelectFiles(e.target.files)
          }
          e.target.value = ''
        }}
      />

      {/* 顶部工具栏（仿微信桌面端输入框上方工具栏） */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={disabled || sharingFiles}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-45"
            title="选择一个或多个文件直传分享（支持 20GB+）"
          >
            {sharingFiles ? (
              <Loader2 className="h-4 w-4 animate-spin text-[#07c160]" />
            ) : (
              <FileUp className="h-4 w-4 text-[#07c160]" />
            )}
            <span>选文件</span>
          </button>

          <button
            type="button"
            disabled={disabled || sharingFiles}
            onClick={() => folderInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-45"
            title="选择整个文件夹生成树形目录分享（零内存预读）"
          >
            <FolderUp className="h-4 w-4 text-amber-500" />
            <span>选文件夹</span>
          </button>

          <button
            type="button"
            disabled={disabled}
            onClick={onOpenCodeModal}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-45"
            title="发送带语法标注与一键复制按钮的代码片段"
          >
            <Code2 className="h-4 w-4 text-sky-600" />
            <span>代码片段</span>
          </button>
        </div>

        <span
          className="hidden items-center gap-1 text-[11px] text-neutral-400 sm:inline-flex"
          title={
            fsAccessSupported
              ? '当前浏览器支持 File System Access API，下载大文件时流式直写磁盘'
              : '当前浏览器不支持 showSaveFilePicker，下载将自动启用 Blob 降级模式'
          }
        >
          <HardDrive className="h-3 w-3" />
          {fsAccessSupported ? '流式落盘就绪 (20GB+)' : 'Blob 降级模式'}
        </span>
      </div>

      {/* 多行输入区 */}
      <textarea
        rows={3}
        value={draft}
        onChange={(e) => onDraftChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        disabled={disabled || sending}
        placeholder={
          disabled
            ? '请先在左侧选择或新建/加入小组...'
            : '输入消息（Enter 发送，Shift + Enter 换行），支持直接拖入文件/文件夹或粘贴截图...'
        }
        className="w-full resize-none rounded-xl border border-neutral-200/80 bg-[#fafafa] px-3 py-2 text-sm leading-relaxed text-neutral-900 placeholder:text-neutral-400 outline-none transition-colors focus:border-[#07c160]/60 focus:bg-white disabled:cursor-not-allowed disabled:opacity-50"
      />

      {/* 底部发送栏 */}
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-[11px] text-neutral-400">
          {sharingFiles
            ? '正在扫描文件目录元数据（不读取文件内容）...'
            : '拖拽文件 / 文件夹到聊天区域可直接共享'}
        </span>

        <div className="flex items-center gap-2.5">
          <span className="hidden text-[11px] text-neutral-400 sm:inline">
            Enter 发送 · Shift+Enter 换行
          </span>
          <button
            type="submit"
            disabled={disabled || sending || !draft.trim()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#07c160] px-4 text-xs font-medium text-white shadow-2xs transition-colors hover:bg-[#06ad56] disabled:cursor-not-allowed disabled:bg-neutral-200 disabled:text-neutral-400"
          >
            <Send className="h-3.5 w-3.5" />
            <span>{sending ? '发送中' : '发送'}</span>
          </button>
        </div>
      </div>
    </form>
  )
}
