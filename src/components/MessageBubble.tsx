import { useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronUp, Code2, Copy, ShieldCheck } from 'lucide-react'
import type { FileTransferTask, FolderDownloadBatch } from '../services/fileTransfer.ts'
import type { ChatMessage, ShareTreeManifest } from '../types/protocol.ts'
import {
  formatFullTime,
  getAvatarLabel,
  parseMessageSegments,
  splitTextWithLinks,
} from '../utils/format.ts'
import { ShareMessageCard } from './ShareMessageCard.tsx'

export interface MessageBubbleProps {
  message: ChatMessage
  isSelf: boolean
  manifest: ShareTreeManifest | undefined
  isShareSelf: boolean
  isShareOwnerOnline: boolean
  tasks: FileTransferTask[]
  batches: FolderDownloadBatch[]
  onDownloadFile: (shareId: string, fileId: string) => void
  onDownloadFolder: (shareId: string, directoryNodeId?: string) => void
  onCancelTransfer: (transferId: string) => void
  onCancelBatch: (batchId: string) => void
}

const COLLAPSE_LINE_THRESHOLD = 18

function CodeBlockCard({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false)
  const lines = useMemo(() => code.split(/\r?\n/), [code])
  const isLong = lines.length > COLLAPSE_LINE_THRESHOLD
  const [expanded, setExpanded] = useState(!isLong)

  const visibleLines = expanded ? lines : lines.slice(0, COLLAPSE_LINE_THRESHOLD)

  async function handleCopyCode() {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <div className="w-full min-w-[260px] max-w-[540px] overflow-hidden rounded-xl border border-neutral-800 bg-[#1e1f22] text-left text-neutral-100 shadow-sm">
      <div className="flex items-center justify-between border-b border-white/10 bg-[#26282c] px-3 py-1.5">
        <div className="flex items-center gap-1.5 text-[11px] text-neutral-300">
          <Code2 className="h-3.5 w-3.5 text-[#07c160]" />
          <span className="font-mono font-medium uppercase">{language || 'text'}</span>
          <span className="text-neutral-500">· {lines.length} 行</span>
        </div>

        <button
          type="button"
          onClick={() => void handleCopyCode()}
          className="inline-flex items-center gap-1 rounded-md border border-white/12 bg-white/6 px-2 py-0.5 text-[11px] font-medium text-neutral-200 transition-colors hover:bg-white/14"
          title="一键复制代码片段"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-[#07c160]" />
              <span className="text-[#07c160]">已复制</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>复制代码</span>
            </>
          )}
        </button>
      </div>

      <div className="overflow-x-auto px-3 py-2.5 font-mono text-xs leading-relaxed">
        <table className="w-full border-collapse">
          <tbody>
            {visibleLines.map((line, index) => (
              <tr key={index} className="align-top">
                <td className="w-8 pr-3 text-right text-[11px] text-neutral-500 select-none">
                  {index + 1}
                </td>
                <td className="whitespace-pre text-neutral-100">{line || ' '}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {isLong && (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="flex w-full items-center justify-center gap-1 border-t border-white/10 bg-white/4 py-1.5 text-[11px] font-medium text-neutral-300 transition-colors hover:bg-white/8 hover:text-white"
        >
          {expanded ? (
            <>
              <ChevronUp className="h-3.5 w-3.5" />
              收起代码
            </>
          ) : (
            <>
              <ChevronDown className="h-3.5 w-3.5" />
              展开其余 {lines.length - COLLAPSE_LINE_THRESHOLD} 行
            </>
          )}
        </button>
      )}
    </div>
  )
}

function RichTextContent({ text }: { text: string }) {
  const tokens = useMemo(() => splitTextWithLinks(text), [text])
  return (
    <>
      {tokens.map((token, idx) =>
        token.type === 'link' ? (
          <a
            key={idx}
            href={token.value}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-current/50 underline-offset-2 hover:opacity-80"
          >
            {token.value}
          </a>
        ) : (
          <span key={idx}>{token.value}</span>
        ),
      )}
    </>
  )
}

export function MessageBubble({
  message,
  isSelf,
  manifest,
  isShareSelf,
  isShareOwnerOnline,
  tasks,
  batches,
  onDownloadFile,
  onDownloadFolder,
  onCancelTransfer,
  onCancelBatch,
}: MessageBubbleProps) {
  const [copiedText, setCopiedText] = useState(false)

  const segments = useMemo(
    () => (message.kind === 'text' ? parseMessageSegments(message.content) : []),
    [message.kind, message.content],
  )

  if (message.kind === 'system') {
    return (
      <div className="flex justify-center py-1">
        <span className="rounded-full bg-neutral-200/75 px-3 py-1 text-[11px] text-neutral-600">
          {message.content}
        </span>
      </div>
    )
  }

  const hasCodeBlock = segments.some((seg) => seg.type === 'code')

  async function handleCopyPlainText() {
    try {
      await navigator.clipboard.writeText(message.content)
      setCopiedText(true)
      setTimeout(() => setCopiedText(false), 1600)
    } catch {
      // ignore
    }
  }

  return (
    <div
      className={`group flex items-start gap-2.5 ${isSelf ? 'flex-row-reverse' : 'flex-row'}`}
    >
      {/* 方形圆角头像（仿微信桌面端风格） */}
      <div
        className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs font-semibold text-white shadow-2xs"
        style={{ backgroundColor: message.senderAvatarColor }}
        title={`${message.senderName}\nECDSA 指纹: ${message.senderId}`}
      >
        {getAvatarLabel(message.senderName)}
      </div>

      {/* 气泡与元信息 */}
      <div className={`flex max-w-[82%] flex-col ${isSelf ? 'items-end' : 'items-start'}`}>
        <div
          className={`mb-1 flex flex-wrap items-center gap-1.5 text-[11px] text-neutral-400 ${
            isSelf ? 'flex-row-reverse' : 'flex-row'
          }`}
        >
          <span className="font-medium text-neutral-600">{message.senderName}</span>
          <span className="font-mono text-[10px] text-neutral-400">
            {message.senderId.slice(0, 6)}
          </span>
          <span className="text-[10px]">{formatFullTime(message.timestamp)}</span>
          <span
            className="inline-flex items-center gap-0.5 text-[10px] text-[#07c160]"
            title={`ECDSA P-256 签名校验通过\nSig: ${message.signature.slice(0, 20)}...`}
          >
            <ShieldCheck className="h-3 w-3" />
          </span>
        </div>

        {message.kind === 'share' ? (
          <ShareMessageCard
            message={message}
            manifest={manifest}
            isSelf={isShareSelf}
            isOwnerOnline={isShareOwnerOnline}
            tasks={tasks}
            batches={batches}
            onDownloadFile={onDownloadFile}
            onDownloadFolder={onDownloadFolder}
            onCancelTransfer={onCancelTransfer}
            onCancelBatch={onCancelBatch}
          />
        ) : hasCodeBlock ? (
          <div className={`flex flex-col gap-2 ${isSelf ? 'items-end' : 'items-start'}`}>
            {segments.map((seg, idx) =>
              seg.type === 'code' ? (
                <CodeBlockCard key={idx} language={seg.language} code={seg.code} />
              ) : (
                <div
                  key={idx}
                  className={`rounded-xl px-3.5 py-2 text-[13.5px] leading-relaxed break-words whitespace-pre-wrap shadow-2xs ${
                    isSelf
                      ? 'rounded-tr-xs bg-[#95ec69] text-neutral-900'
                      : 'rounded-tl-xs border border-neutral-200/80 bg-white text-neutral-900'
                  }`}
                >
                  <RichTextContent text={seg.content} />
                </div>
              ),
            )}
          </div>
        ) : (
          <div className={`flex items-end gap-1.5 ${isSelf ? 'flex-row-reverse' : 'flex-row'}`}>
            <div
              className={`rounded-xl px-3.5 py-2 text-[13.5px] leading-relaxed break-words whitespace-pre-wrap shadow-2xs ${
                isSelf
                  ? 'rounded-tr-xs bg-[#95ec69] text-neutral-900'
                  : 'rounded-tl-xs border border-neutral-200/80 bg-white text-neutral-900'
              }`}
            >
              <RichTextContent text={message.content} />
            </div>

            <button
              type="button"
              onClick={() => void handleCopyPlainText()}
              className="mb-0.5 rounded-md p-1 text-neutral-400 opacity-0 transition-opacity hover:bg-neutral-200/70 hover:text-neutral-700 group-hover:opacity-100"
              title="复制消息文本"
              aria-label="复制消息文本"
            >
              {copiedText ? (
                <Check className="h-3.5 w-3.5 text-[#07c160]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
