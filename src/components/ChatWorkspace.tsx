import { useEffect, useRef, useState, type DragEvent } from 'react'
import {
  Activity,
  ArrowDown,
  ArrowUpDown,
  Check,
  Copy,
  FolderUp,
  Lock,
  LogOut,
  MessageSquare,
  PanelLeft,
  Plus,
  RefreshCw,
  ShieldCheck,
  Users,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react'
import { fileTransfer, type FileTransferTask, type FolderDownloadBatch } from '../services/fileTransfer.ts'
import type {
  ChatMessage,
  LocalIdentity,
  PeerIdentity,
  RoomConnectionState,
  ShareTreeManifest,
} from '../types/protocol.ts'
import { formatTimelineDivider } from '../utils/format.ts'
import type { RoomNetworkTelemetry } from '../utils/networkStats.ts'
import { MessageBubble } from './MessageBubble.tsx'
import { MessageComposer } from './MessageComposer.tsx'

export interface ChatWorkspaceProps {
  identity: LocalIdentity | null
  connectionState: RoomConnectionState
  peers: PeerIdentity[]
  messages: ChatMessage[]
  manifestsById: Map<string, ShareTreeManifest>
  transferTasks: FileTransferTask[]
  folderBatches: FolderDownloadBatch[]
  activeTransferCount: number
  telemetry: RoomNetworkTelemetry
  fsAccessSupported: boolean
  draftMessage: string
  sendingMessage: boolean
  sharingFiles: boolean
  onDraftChange: (value: string) => void
  onSendMessage: () => void
  onSelectFiles: (files: FileList | File[]) => void
  onDropDataTransfer: (dataTransfer: DataTransfer) => void
  onOpenCodeModal: () => void
  onOpenJoinModal: () => void
  onManualHistorySync: () => void
  onToggleTransferDrawer: () => void
  onLeaveRoom: () => void
  onToggleMobileSidebar: () => void
  onDownloadFile: (shareId: string, fileId: string) => void
  onDownloadFolder: (shareId: string, directoryNodeId?: string) => void
  onCancelTransfer: (transferId: string) => void
  onCancelBatch: (batchId: string) => void
}

const TIME_DIVIDER_GAP_MS = 5 * 60 * 1000

function getNetworkPillContent(
  connectionState: RoomConnectionState,
  telemetry: RoomNetworkTelemetry,
): {
  label: string
  detail: string
  toneClass: string
  isOnline: boolean
} {
  if (connectionState.status === 'error') {
    return {
      label: '连接异常',
      detail: connectionState.lastError || '信令或节点连接异常',
      toneClass: 'border-rose-200 bg-rose-50 text-rose-700',
      isOnline: false,
    }
  }

  if (connectionState.status === 'connecting' || connectionState.status === 'reconnecting') {
    return {
      label: connectionState.status === 'reconnecting' ? '信令重连中...' : '连接 Nostr 中...',
      detail: `Relays ${connectionState.connectedRelays}/${connectionState.totalRelays}`,
      toneClass: 'border-amber-200 bg-amber-50 text-amber-700',
      isOnline: false,
    }
  }

  const relayText = `Relay ${connectionState.connectedRelays}/${connectionState.totalRelays}`

  if (telemetry.avgRttMs !== null) {
    const pathText =
      telemetry.relayCount > 0 && telemetry.directCount === 0
        ? 'TURN 中继'
        : telemetry.relayCount > 0
          ? `直连 ${telemetry.directCount} / 中继 ${telemetry.relayCount}`
          : 'P2P 直连'
    const isHighLatency = telemetry.avgRttMs > 220
    return {
      label: `${pathText} ${telemetry.avgRttMs}ms · ${relayText}`,
      detail: `平均往返延迟 ${telemetry.avgRttMs}ms（最低 ${telemetry.minRttMs ?? telemetry.avgRttMs}ms）· Nostr ${relayText}`,
      toneClass: isHighLatency
        ? 'border-amber-200 bg-amber-50 text-amber-700'
        : 'border-emerald-200 bg-emerald-50 text-emerald-700',
      isOnline: true,
    }
  }

  if (connectionState.peerCount > 0) {
    return {
      label: `P2P 已建链 · ${relayText}`,
      detail: `已连接 ${connectionState.peerCount} 个远端节点 · Nostr ${relayText}`,
      toneClass: 'border-emerald-200 bg-emerald-50 text-emerald-700',
      isOnline: true,
    }
  }

  return {
    label: `信令就绪 · ${relayText}`,
    detail: `已接入 ${connectionState.connectedRelays}/${connectionState.totalRelays} 个公共 Nostr Relay，等待同组成员接入`,
    toneClass: 'border-emerald-200/80 bg-emerald-50/70 text-emerald-700',
    isOnline: connectionState.connectedRelays > 0,
  }
}

export function ChatWorkspace({
  identity,
  connectionState,
  peers,
  messages,
  manifestsById,
  transferTasks,
  folderBatches,
  activeTransferCount,
  telemetry,
  fsAccessSupported,
  draftMessage,
  sendingMessage,
  sharingFiles,
  onDraftChange,
  onSendMessage,
  onSelectFiles,
  onDropDataTransfer,
  onOpenCodeModal,
  onOpenJoinModal,
  onManualHistorySync,
  onToggleTransferDrawer,
  onLeaveRoom,
  onToggleMobileSidebar,
  onDownloadFile,
  onDownloadFolder,
  onCancelTransfer,
  onCancelBatch,
}: ChatWorkspaceProps) {
  const [isDragging, setIsDragging] = useState(false)
  const [copiedRoomHash, setCopiedRoomHash] = useState(false)
  const [scrolledUpRoomId, setScrolledUpRoomId] = useState<string | null>(null)

  const dragDepthRef = useRef(0)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const messageEndRef = useRef<HTMLDivElement | null>(null)
  const isNearBottomRef = useRef(true)

  const isInRoom = connectionState.status !== 'idle' && connectionState.roomId !== null
  const showScrollBottom =
    isInRoom && messages.length > 0 && scrolledUpRoomId === connectionState.roomId
  const onlineTotal = isInRoom ? peers.length + 1 : 0
  const networkPill = getNetworkPillContent(connectionState, telemetry)

  useEffect(() => {
    if (!isInRoom) return
    if (isNearBottomRef.current) {
      messageEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [messages.length, isInRoom])

  useEffect(() => {
    // 切换房间时滚到底部
    if (isInRoom) {
      isNearBottomRef.current = true
      requestAnimationFrame(() => {
        messageEndRef.current?.scrollIntoView({ behavior: 'auto' })
      })
    }
  }, [connectionState.roomId, isInRoom])

  function handleFeedScroll() {
    const el = scrollContainerRef.current
    if (!el) return
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    const nearBottom = distance < 120
    isNearBottomRef.current = nearBottom
    setScrolledUpRoomId(!nearBottom && connectionState.roomId ? connectionState.roomId : null)
  }

  function handleDragEnter(e: DragEvent<HTMLElement>) {
    if (!isInRoom) return
    if (!Array.from(e.dataTransfer.types).includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current += 1
    setIsDragging(true)
  }

  function handleDragOver(e: DragEvent<HTMLElement>) {
    if (!isInRoom) return
    if (!Array.from(e.dataTransfer.types).includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
  }

  function handleDragLeave(e: DragEvent<HTMLElement>) {
    if (!isInRoom) return
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) {
      setIsDragging(false)
    }
  }

  function handleDrop(e: DragEvent<HTMLElement>) {
    if (!isInRoom) return
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = 0
    setIsDragging(false)
    if (e.dataTransfer.files.length > 0 || e.dataTransfer.items.length > 0) {
      onDropDataTransfer(e.dataTransfer)
    }
  }

  async function handleCopyRoomHash() {
    if (!connectionState.roomId) return
    try {
      await navigator.clipboard.writeText(connectionState.roomId)
      setCopiedRoomHash(true)
      setTimeout(() => setCopiedRoomHash(false), 1600)
    } catch {
      // ignore
    }
  }

  return (
    <main
      className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-[#f3f3f3]"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* 拖拽文件/文件夹全局遮罩 */}
      {isDragging && isInRoom && (
        <div className="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[#07c160] bg-emerald-50/92 text-emerald-900 backdrop-blur-xs">
          <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#07c160]/15 text-[#07c160]">
            <FolderUp className="h-8 w-8" />
          </div>
          <p className="text-base font-semibold">松开即可向小组直传共享</p>
          <p className="mt-1 text-xs text-emerald-700">
            支持单文件、多文件与嵌套文件夹 · 仅发送目录元数据，绝不预读内容（支持 20GB+）
          </p>
        </div>
      )}

      {/* 顶部栏：小组名称、在线人数、连接延迟/中继状态与操作按钮 */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-neutral-200/90 bg-[#f7f7f7] px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onToggleMobileSidebar}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-200/70 md:hidden"
            title="展开/收起小组栏"
            aria-label="展开或收起小组栏"
          >
            <PanelLeft className="h-4.5 w-4.5" />
          </button>

          {isInRoom ? (
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-[15px] font-semibold text-neutral-900">
                  {connectionState.groupName}
                </h1>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-neutral-200/80 px-2 py-0.5 text-[11px] font-medium text-neutral-700">
                  <Users className="h-3 w-3 text-neutral-500" />
                  {onlineTotal} 人在线
                </span>
              </div>

              {connectionState.roomId && (
                <div className="flex items-center gap-1.5 text-[10.5px] text-neutral-400">
                  <span className="font-mono">
                    Room #{connectionState.roomId.slice(0, 12)}…{connectionState.roomId.slice(-6)}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyRoomHash()}
                    className="rounded p-0.5 text-neutral-400 hover:bg-neutral-200/70 hover:text-neutral-700"
                    title="复制房间 SHA-256 哈希"
                  >
                    {copiedRoomHash ? (
                      <Check className="h-3 w-3 text-[#07c160]" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4.5 w-4.5 text-[#07c160]" />
              <span className="text-sm font-semibold text-neutral-800">PeerDrop Group</span>
            </div>
          )}
        </div>

        {/* 右侧：连接延迟/中继状态 + 快捷操作 */}
        <div className="flex shrink-0 items-center gap-2">
          {isInRoom && (
            <>
              <div
                className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium sm:inline-flex ${networkPill.toneClass}`}
                title={networkPill.detail}
              >
                {telemetry.avgRttMs !== null ? (
                  <Activity className="h-3.5 w-3.5 shrink-0" />
                ) : networkPill.isOnline ? (
                  <Wifi className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <WifiOff className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className="max-w-52 truncate">{networkPill.label}</span>
              </div>

              <button
                type="button"
                onClick={onManualHistorySync}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-neutral-200/90 bg-white px-2.5 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-50 hover:text-neutral-900"
                title="向在线成员增量拉取缺失历史消息"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">同步历史</span>
              </button>

              <button
                type="button"
                onClick={onToggleTransferDrawer}
                className={`relative inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                  activeTransferCount > 0
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                    : 'border-neutral-200/90 bg-white text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900'
                }`}
                title="打开实时文件传输任务列表"
              >
                <ArrowUpDown className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">传输</span>
                {activeTransferCount > 0 && (
                  <span className="rounded-full bg-[#07c160] px-1.5 py-0.2 font-mono text-[10px] font-semibold text-white">
                    {activeTransferCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={onLeaveRoom}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-neutral-200/90 bg-white px-2.5 text-xs font-medium text-neutral-600 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                title="退出当前小组房间"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">退出</span>
              </button>
            </>
          )}
        </div>
      </header>

      {/* 中部主消息流 / 未加入欢迎页 */}
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollContainerRef}
          onScroll={handleFeedScroll}
          className="h-full overflow-y-auto px-4 py-4 sm:px-6"
        >
          {!isInRoom ? (
            <div className="mx-auto flex h-full max-w-lg flex-col items-center justify-center text-center">
              <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-[#07c160]/12 text-[#07c160] shadow-xs ring-1 ring-[#07c160]/20">
                <MessageSquare className="h-8 w-8" />
              </div>
              <h2 className="text-lg font-semibold text-neutral-900">
                欢迎使用 PeerDrop Group
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-neutral-500">
                零中心服务器的端到端加密 P2P 群聊与 20GB 级文件夹直传工具。在左侧选择最近小组一键重连，或立即创建/加入一个新小组。
              </p>

              <button
                type="button"
                onClick={onOpenJoinModal}
                className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-[#07c160] px-5 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-[#06ad56]"
              >
                <Plus className="h-4 w-4" />
                新建 / 加入小组
              </button>

              <div className="mt-8 grid w-full grid-cols-1 gap-2.5 text-left sm:grid-cols-3">
                <div className="rounded-xl border border-neutral-200/80 bg-white/85 p-3">
                  <Lock className="mb-1.5 h-4 w-4 text-[#07c160]" />
                  <div className="text-xs font-semibold text-neutral-800">ECDSA 身份验签</div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-neutral-500">
                    本地 Web Crypto 密钥对，消息与身份自动签名防伪造
                  </p>
                </div>

                <div className="rounded-xl border border-neutral-200/80 bg-white/85 p-3">
                  <Zap className="mb-1.5 h-4 w-4 text-amber-500" />
                  <div className="text-xs font-semibold text-neutral-800">20GB 级流式直传</div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-neutral-500">
                    16KB 按需切片 + 256KB 背压 + 硬盘直写，内存零堆积
                  </p>
                </div>

                <div className="rounded-xl border border-neutral-200/80 bg-white/85 p-3">
                  <FolderUp className="mb-1.5 h-4 w-4 text-sky-600" />
                  <div className="text-xs font-semibold text-neutral-800">树形目录共享</div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-neutral-500">
                    支持拖拽文件夹展开目录树，单文件或整目录按需下载
                  </p>
                </div>
              </div>
            </div>
          ) : messages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center text-neutral-400">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-neutral-300 shadow-2xs ring-1 ring-neutral-200/70">
                <MessageSquare className="h-6 w-6" />
              </div>
              <p className="text-sm font-medium text-neutral-600">
                已进入小组「{connectionState.groupName}」
              </p>
              <p className="mt-1 max-w-sm text-xs leading-relaxed text-neutral-400">
                发送文字、代码片段，或直接将文件/文件夹拖拽到此处共享。新成员加入后将自动增量同步近期聊天记录。
              </p>
            </div>
          ) : (
            <div className="mx-auto max-w-4xl space-y-4">
              {messages.map((msg, index) => {
                const prevMsg = index > 0 ? messages[index - 1] : null
                const showDivider =
                  !prevMsg || msg.timestamp - prevMsg.timestamp >= TIME_DIVIDER_GAP_MS
                const isSelf = identity?.id === msg.senderId
                const manifest =
                  msg.kind === 'share' && msg.shareTreeId
                    ? manifestsById.get(msg.shareTreeId)
                    : undefined
                const isShareSelf =
                  isSelf || (manifest ? fileTransfer.isLocalShare(manifest.shareId) : false)
                const isShareOwnerOnline = manifest
                  ? !isShareSelf &&
                    (fileTransfer.isShareAvailableFromPeer(manifest.shareId) ||
                      peers.some(
                        (peer) =>
                          peer.peerId === manifest.ownerPeerId || peer.id === manifest.ownerId,
                      ))
                  : false

                return (
                  <div key={msg.id} className="space-y-3">
                    {showDivider && (
                      <div className="flex justify-center">
                        <span className="rounded-md bg-neutral-200/70 px-2.5 py-0.5 text-[11px] text-neutral-500">
                          {formatTimelineDivider(msg.timestamp)}
                        </span>
                      </div>
                    )}

                    <MessageBubble
                      message={msg}
                      isSelf={isSelf}
                      manifest={manifest}
                      isShareSelf={isShareSelf}
                      isShareOwnerOnline={isShareOwnerOnline}
                      tasks={transferTasks}
                      batches={folderBatches}
                      onDownloadFile={onDownloadFile}
                      onDownloadFolder={onDownloadFolder}
                      onCancelTransfer={onCancelTransfer}
                      onCancelBatch={onCancelBatch}
                    />
                  </div>
                )
              })}
              <div ref={messageEndRef} />
            </div>
          )}
        </div>

        {/* 滚动到底部快捷胶囊 */}
        {showScrollBottom && isInRoom && (
          <button
            type="button"
            onClick={() => {
              isNearBottomRef.current = true
              setScrolledUpRoomId(null)
              messageEndRef.current?.scrollIntoView({ behavior: 'smooth' })
            }}
            className="absolute right-5 bottom-4 inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white/95 px-3 py-1.5 text-xs font-medium text-neutral-700 shadow-md transition-transform hover:scale-105 hover:text-[#07c160]"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            回到底部
          </button>
        )}
      </div>

      {/* 底部输入区 */}
      <MessageComposer
        disabled={!isInRoom}
        sending={sendingMessage}
        sharingFiles={sharingFiles}
        fsAccessSupported={fsAccessSupported}
        draft={draftMessage}
        onDraftChange={onDraftChange}
        onSend={onSendMessage}
        onSelectFiles={onSelectFiles}
        onOpenCodeModal={onOpenCodeModal}
      />
    </main>
  )
}
