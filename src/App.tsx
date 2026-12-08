import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, X, XCircle } from 'lucide-react'
import { ChatWorkspace } from './components/ChatWorkspace.tsx'
import { CodeSnippetModal } from './components/CodeSnippetModal.tsx'
import { GroupSidebar } from './components/GroupSidebar.tsx'
import { IdentityModal } from './components/IdentityModal.tsx'
import { JoinGroupModal } from './components/JoinGroupModal.tsx'
import { NavigationRail } from './components/NavigationRail.tsx'
import { NetworkSettingsModal } from './components/NetworkSettingsModal.tsx'
import { TransferDrawer } from './components/TransferDrawer.tsx'
import {
  extractFilesFromDataTransfer,
  fileTransfer,
  formatByteSize,
  isFileSystemAccessSupported,
  type FileTransferTask,
  type FolderDownloadBatch,
} from './services/fileTransfer.ts'
import {
  createLocalIdentity,
  getOrCreateLocalIdentity,
  importIdentity,
  updateLocalIdentityProfile,
} from './services/identity.ts'
import { p2pRoom } from './services/p2pRoom.ts'
import type {
  ChatMessage,
  LocalIdentity,
  PeerIdentity,
  RoomConnectionState,
  ShareTreeManifest,
} from './types/protocol.ts'
import { summarizeMessageForList } from './utils/format.ts'
import {
  collectRoomNetworkTelemetry,
  type RoomNetworkTelemetry,
} from './utils/networkStats.ts'
import {
  buildJoinNetworkOptions,
  loadNetworkSettings,
  loadRecentGroups,
  removeRecentGroup,
  saveNetworkSettings,
  updateRecentGroupPreview,
  upsertRecentGroup,
  type NetworkSettings,
  type RecentGroupRecord,
} from './utils/storage.ts'

const EMPTY_TELEMETRY: RoomNetworkTelemetry = {
  avgRttMs: null,
  minRttMs: null,
  directCount: 0,
  relayCount: 0,
  peers: {},
}

interface ToastState {
  id: number
  kind: 'success' | 'error'
  text: string
}

function App() {
  // 1. 本地 ECDSA 身份
  const [identity, setIdentity] = useState<LocalIdentity | null>(null)
  const [identityLoading, setIdentityLoading] = useState(true)

  // 2. P2P 房间与文件传输实时状态
  const [connectionState, setConnectionState] = useState<RoomConnectionState>(() =>
    p2pRoom.getConnectionState(),
  )
  const [peers, setPeers] = useState<PeerIdentity[]>(() => p2pRoom.getPeers())
  const [messages, setMessages] = useState<ChatMessage[]>(() => p2pRoom.getMessages())
  const [manifests, setManifests] = useState<ShareTreeManifest[]>(() =>
    fileTransfer.getManifests(),
  )
  const [transferTasks, setTransferTasks] = useState<FileTransferTask[]>(() =>
    fileTransfer.getTasks(),
  )
  const [folderBatches, setFolderBatches] = useState<FolderDownloadBatch[]>(() =>
    fileTransfer.getFolderBatches(),
  )
  const [telemetry, setTelemetry] = useState<RoomNetworkTelemetry>(EMPTY_TELEMETRY)

  // 3. 本地持久化：最近小组 & 自定义网络设置
  const [recentGroups, setRecentGroups] = useState<RecentGroupRecord[]>(() => loadRecentGroups())
  const [networkSettings, setNetworkSettings] = useState<NetworkSettings>(() =>
    loadNetworkSettings(),
  )
  const activeCredentialsRef = useRef<{ groupName: string; password: string } | null>(null)

  // 4. UI 交互状态
  const [activeModal, setActiveModal] = useState<'identity' | 'network' | 'join' | null>(null)
  const [codeModalOpen, setCodeModalOpen] = useState(false)
  const [transferDrawerOpen, setTransferDrawerOpen] = useState(false)
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(true)
  const [joiningRoom, setJoiningRoom] = useState(false)
  const [joiningRoomId, setJoiningRoomId] = useState<string | null>(null)
  const [draftMessage, setDraftMessage] = useState('')
  const [sendingMessage, setSendingMessage] = useState(false)
  const [sharingFiles, setSharingFiles] = useState(false)
  const [toast, setToast] = useState<ToastState | null>(null)

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showToast = useCallback((kind: 'success' | 'error', text: string) => {
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current)
    }
    setToast({ id: Date.now(), kind, text })
    toastTimerRef.current = setTimeout(() => {
      setToast(null)
      toastTimerRef.current = null
    }, 4200)
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        clearTimeout(toastTimerRef.current)
      }
    }
  }, [])

  // 初始化本地 ECDSA P-256 身份
  useEffect(() => {
    let active = true
    getOrCreateLocalIdentity()
      .then((loaded) => {
        if (active) setIdentity(loaded)
      })
      .catch((err) => {
        if (active) {
          showToast('error', err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (active) setIdentityLoading(false)
      })

    return () => {
      active = false
    }
  }, [showToast])

  // 订阅底层 P2P 房间与文件传输服务事件
  useEffect(() => {
    const unsubConn = p2pRoom.onConnectionStateChange(setConnectionState)
    const unsubPeers = p2pRoom.onPeersChange(setPeers)
    const unsubMsgs = p2pRoom.onMessagesChange((nextMessages) => {
      setMessages(nextMessages)
      const roomId = p2pRoom.getConnectionState().roomId
      const lastMsg = nextMessages[nextMessages.length - 1]
      if (roomId && lastMsg) {
        const preview = summarizeMessageForList(lastMsg.content, lastMsg.kind)
        setRecentGroups((prev) => updateRecentGroupPreview(prev, roomId, preview, lastMsg.timestamp))
      }
    })
    const unsubManifests = fileTransfer.onManifestsChange(setManifests)
    const unsubTasks = fileTransfer.onTasksChange(setTransferTasks)
    const unsubBatches = fileTransfer.onBatchesChange(setFolderBatches)

    return () => {
      unsubConn()
      unsubPeers()
      unsubMsgs()
      unsubManifests()
      unsubTasks()
      unsubBatches()
    }
  }, [])

  // 定时采样 WebRTC RTCPeerConnection 延迟与直连/中继状态（只读 getStats）
  useEffect(() => {
    if (connectionState.status === 'idle' || connectionState.peerCount === 0) {
      return
    }

    let cancelled = false
    const sample = async () => {
      const result = await collectRoomNetworkTelemetry(p2pRoom.getRawPeers())
      if (!cancelled) {
        setTelemetry(result)
      }
    }

    void sample()
    const timer = setInterval(() => {
      void sample()
    }, 2500)

    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [connectionState.status, connectionState.peerCount, connectionState.roomId])

  const activeTelemetry =
    connectionState.status === 'idle' || connectionState.peerCount === 0
      ? EMPTY_TELEMETRY
      : telemetry

  const manifestsById = useMemo(() => {
    const map = new Map<string, ShareTreeManifest>()
    for (const manifest of manifests) {
      map.set(manifest.shareId, manifest)
    }
    return map
  }, [manifests])

  const fsAccessSupported = useMemo(() => isFileSystemAccessSupported(), [])

  const activeTransferCount = useMemo(
    () =>
      transferTasks.filter(
        (task) => task.status === 'waiting' || task.status === 'transferring',
      ).length,
    [transferTasks],
  )

  const hasCustomNetworkConfig = useMemo(
    () =>
      networkSettings.iceServers.some((item) => item.enabled) ||
      networkSettings.customRelayUrls.length > 0,
    [networkSettings],
  )

  const isInRoom = connectionState.status !== 'idle' && connectionState.roomId !== null
  const onlineMemberCount = isInRoom ? peers.length + 1 : 0

  // 加入/切换小组的统一核心逻辑
  async function connectToGroup(params: {
    groupName: string
    password: string
    remember: boolean
    settingsOverride?: NetworkSettings
    quickRoomId?: string
  }): Promise<void> {
    if (!identity) {
      throw new Error('本地 ECDSA 身份尚未初始化完成，请稍候重试')
    }

    const effectiveSettings = params.settingsOverride ?? networkSettings
    const networkOptions = buildJoinNetworkOptions(effectiveSettings)

    setJoiningRoom(true)
    if (params.quickRoomId) {
      setJoiningRoomId(params.quickRoomId)
    }

    try {
      const state = await p2pRoom.join(params.groupName, params.password, {
        identity,
        ...networkOptions,
      })

      activeCredentialsRef.current = {
        groupName: state.groupName ?? params.groupName.trim(),
        password: params.password,
      }

      if (params.remember && state.roomId && state.groupName) {
        setRecentGroups((prev) =>
          upsertRecentGroup(prev, {
            roomId: state.roomId!,
            groupName: state.groupName!,
            password: params.password,
            lastJoinedAt: Date.now(),
          }),
        )
      }

      setMobileSidebarOpen(false)
      showToast('success', `已进入小组「${state.groupName ?? params.groupName}」`)
    } finally {
      setJoiningRoom(false)
      setJoiningRoomId(null)
    }
  }

  async function handleJoinModalSubmit(params: {
    groupName: string
    password: string
    remember: boolean
  }) {
    await connectToGroup(params)
    setActiveModal(null)
  }

  async function handleQuickReconnect(group: RecentGroupRecord) {
    try {
      await connectToGroup({
        groupName: group.groupName,
        password: group.password,
        remember: true,
        quickRoomId: group.roomId,
      })
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err))
    }
  }

  function handleRemoveRecentGroup(roomId: string) {
    setRecentGroups((prev) => removeRecentGroup(prev, roomId))
    showToast('success', '已从最近小组列表中移除')
  }

  async function handleLeaveRoom() {
    await p2pRoom.leave()
    activeCredentialsRef.current = null
    setTelemetry(EMPTY_TELEMETRY)
    showToast('success', '已退出当前小组房间')
  }

  // 身份管理操作
  async function handleUpdateProfile(updates: { nickname?: string; avatarColor?: string }) {
    try {
      const updated = await updateLocalIdentityProfile(updates)
      setIdentity(updated)
      await p2pRoom.updateLocalIdentity(updated)
      showToast('success', '本地身份资料已更新并同步至当前小组')
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err))
    }
  }

  async function handleImportIdentity(rawJson: string) {
    try {
      const imported = await importIdentity(rawJson)
      setIdentity(imported)
      await p2pRoom.updateLocalIdentity(imported)
      showToast('success', `已成功恢复身份「${imported.nickname}」(${imported.id.slice(0, 8)})`)
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err))
      throw err
    }
  }

  async function handleRegenerateIdentity() {
    try {
      const fresh = await createLocalIdentity()
      setIdentity(fresh)
      await p2pRoom.updateLocalIdentity(fresh)
      showToast('success', `已生成全新 ECDSA 身份：${fresh.nickname} (${fresh.id.slice(0, 8)})`)
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err))
    }
  }

  // 网络与存储设置保存
  async function handleSaveNetworkSettings(next: NetworkSettings, reconnectNow: boolean) {
    setNetworkSettings(next)
    saveNetworkSettings(next)

    if (reconnectNow && activeCredentialsRef.current) {
      try {
        const creds = activeCredentialsRef.current
        await connectToGroup({
          groupName: creds.groupName,
          password: creds.password,
          remember: recentGroups.some((g) => g.roomId === connectionState.roomId),
          settingsOverride: next,
        })
        showToast('success', '网络配置已保存并重新连接当前小组')
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : String(err))
      }
      return
    }

    showToast('success', '网络与存储配置已保存（下次加入或重连小组时生效）')
  }

  // 聊天与代码片段发送
  async function handleSendTextMessage() {
    if (!isInRoom || sendingMessage) return
    const content = draftMessage.trim()
    if (!content) return

    setSendingMessage(true)
    try {
      await p2pRoom.sendChatMessage(content)
      setDraftMessage('')
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err))
    } finally {
      setSendingMessage(false)
    }
  }

  async function handleSendCodeSnippet(formattedMessage: string) {
    if (!isInRoom || sendingMessage) {
      throw new Error('尚未加入小组房间，无法发送代码片段')
    }
    setSendingMessage(true)
    try {
      await p2pRoom.sendChatMessage(formattedMessage)
    } finally {
      setSendingMessage(false)
    }
  }

  async function handleManualHistorySync() {
    if (!isInRoom) return
    await p2pRoom.requestHistorySync()
    showToast('success', '已向在线成员发起历史消息增量同步')
  }

  // 文件 / 文件夹共享与下载
  async function handleShareFilesInput(files: FileList | File[]) {
    if (!isInRoom || sharingFiles || files.length === 0) return
    setSharingFiles(true)
    try {
      const manifest = await fileTransfer.shareFiles(files)
      const label =
        manifest.root.type === 'directory'
          ? `文件夹「${manifest.rootName}」（${manifest.totalFiles} 个文件，${formatByteSize(manifest.totalBytes)}）`
          : `文件「${manifest.rootName}」（${formatByteSize(manifest.totalBytes)}）`
      showToast('success', `已发布${label}，群友可按需 P2P 直传下载`)
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err))
    } finally {
      setSharingFiles(false)
    }
  }

  async function handleDropDataTransfer(dataTransfer: DataTransfer) {
    if (!isInRoom || sharingFiles) return
    setSharingFiles(true)
    try {
      const extracted = await extractFilesFromDataTransfer(dataTransfer)
      if (extracted.length === 0) return
      const manifest = await fileTransfer.shareFiles(extracted)
      const label =
        manifest.root.type === 'directory'
          ? `文件夹「${manifest.rootName}」（${manifest.totalFiles} 个文件，${formatByteSize(manifest.totalBytes)}）`
          : `文件「${manifest.rootName}」（${formatByteSize(manifest.totalBytes)}）`
      showToast('success', `已通过拖拽共享${label}`)
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err))
    } finally {
      setSharingFiles(false)
    }
  }

  async function handleDownloadFile(shareId: string, fileId: string) {
    try {
      const task = await fileTransfer.downloadFile(shareId, fileId)
      if (!task) return
      showToast(
        'success',
        `开始接收「${task.fileName}」（${task.storageMode === 'fs-stream' ? '硬盘流式直写' : 'Blob 降级模式'}）`,
      )
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err))
    }
  }

  async function handleDownloadFolder(shareId: string, directoryNodeId?: string) {
    try {
      const batch = await fileTransfer.downloadFolder(shareId, directoryNodeId)
      if (!batch) return
      showToast(
        'success',
        `开始批量下载「${batch.folderName}」（共 ${batch.totalFiles} 个文件）`,
      )
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="relative flex h-screen w-screen overflow-hidden bg-neutral-200 text-neutral-900">
      {/* 1. 最左侧窄边栏（导航栏） */}
      <NavigationRail
        identity={identity}
        identityLoading={identityLoading}
        connectionState={connectionState}
        onlineMemberCount={onlineMemberCount}
        activeTransferCount={activeTransferCount}
        hasCustomNetworkConfig={hasCustomNetworkConfig}
        sidebarVisibleOnMobile={mobileSidebarOpen}
        activeModal={activeModal}
        transferDrawerOpen={transferDrawerOpen}
        onSelectGroupsView={() => {
          setActiveModal(null)
          setTransferDrawerOpen(false)
          setMobileSidebarOpen((prev) => !prev)
        }}
        onOpenIdentityModal={() => setActiveModal('identity')}
        onOpenNetworkModal={() => setActiveModal('network')}
        onToggleTransferDrawer={() => setTransferDrawerOpen((prev) => !prev)}
      />

      {/* 2. 中间栏（小组与成员栏）— 桌面端常驻，移动端可平滑抽屉切换 */}
      <div
        className={`${
          mobileSidebarOpen ? 'fixed inset-y-0 left-[68px] right-0 z-30 flex md:static' : 'hidden md:flex'
        } shrink-0`}
      >
        <GroupSidebar
          identity={identity}
          connectionState={connectionState}
          peers={peers}
          recentGroups={recentGroups}
          joiningRoomId={joiningRoomId}
          telemetry={activeTelemetry}
          onOpenJoinModal={() => setActiveModal('join')}
          onQuickReconnect={(group) => void handleQuickReconnect(group)}
          onRemoveRecentGroup={handleRemoveRecentGroup}
          onLeaveRoom={() => void handleLeaveRoom()}
        />
      </div>

      {/* 3. 右侧主聊天区 */}
      <ChatWorkspace
        identity={identity}
        connectionState={connectionState}
        peers={peers}
        messages={messages}
        manifestsById={manifestsById}
        transferTasks={transferTasks}
        folderBatches={folderBatches}
        activeTransferCount={activeTransferCount}
        telemetry={activeTelemetry}
        fsAccessSupported={fsAccessSupported}
        draftMessage={draftMessage}
        sendingMessage={sendingMessage}
        sharingFiles={sharingFiles}
        onDraftChange={setDraftMessage}
        onSendMessage={() => void handleSendTextMessage()}
        onSelectFiles={(files) => void handleShareFilesInput(files)}
        onDropDataTransfer={(dt) => void handleDropDataTransfer(dt)}
        onOpenCodeModal={() => setCodeModalOpen(true)}
        onOpenJoinModal={() => setActiveModal('join')}
        onManualHistorySync={() => void handleManualHistorySync()}
        onToggleTransferDrawer={() => setTransferDrawerOpen((prev) => !prev)}
        onLeaveRoom={() => void handleLeaveRoom()}
        onToggleMobileSidebar={() => setMobileSidebarOpen((prev) => !prev)}
        onDownloadFile={(shareId, fileId) => void handleDownloadFile(shareId, fileId)}
        onDownloadFolder={(shareId, dirId) => void handleDownloadFolder(shareId, dirId)}
        onCancelTransfer={(transferId) => fileTransfer.cancelTransfer(transferId)}
        onCancelBatch={(batchId) => fileTransfer.cancelFolderBatch(batchId)}
      />

      {/* 浮动 Toast 通知 */}
      {toast && (
        <div
          key={toast.id}
          role="status"
          className={`fixed top-4 right-4 z-50 flex max-w-md items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-lg backdrop-blur-xs ${
            toast.kind === 'error'
              ? 'border-rose-200 bg-rose-50/95 text-rose-800'
              : 'border-emerald-200 bg-white/95 text-neutral-800'
          }`}
        >
          {toast.kind === 'error' ? (
            <XCircle className="h-4 w-4 shrink-0 text-rose-500" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[#07c160]" />
          )}
          <span className="leading-snug">{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="ml-1 rounded p-0.5 text-neutral-400 hover:bg-black/5 hover:text-neutral-700"
            aria-label="关闭通知"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 弹窗 1：新建 / 加入小组 */}
      <JoinGroupModal
        open={activeModal === 'join'}
        joining={joiningRoom}
        onClose={() => setActiveModal(null)}
        onSubmit={handleJoinModalSubmit}
      />

      {/* 弹窗 2：身份与 ECDSA 密钥管理 */}
      <IdentityModal
        open={activeModal === 'identity'}
        identity={identity}
        onClose={() => setActiveModal(null)}
        onUpdateProfile={handleUpdateProfile}
        onImportIdentity={handleImportIdentity}
        onRegenerateIdentity={handleRegenerateIdentity}
        onNotify={showToast}
      />

      {/* 弹窗 3：网络与存储设置（自定义 STUN/TURN、Nostr Relay 与缓存管理） */}
      <NetworkSettingsModal
        open={activeModal === 'network'}
        settings={networkSettings}
        isInRoom={isInRoom}
        currentGroupName={connectionState.groupName}
        onClose={() => setActiveModal(null)}
        onSaveSettings={handleSaveNetworkSettings}
        onClearCurrentRoomHistory={() => {
          p2pRoom.clearCurrentRoomHistory()
          showToast('success', '已清空当前小组的本机历史消息缓存')
        }}
        onNotify={showToast}
      />

      {/* 弹窗 4：发送代码片段 */}
      <CodeSnippetModal
        open={codeModalOpen}
        sending={sendingMessage}
        onClose={() => setCodeModalOpen(false)}
        onSendCode={handleSendCodeSnippet}
      />

      {/* 实时传输任务右侧抽屉 */}
      <TransferDrawer
        open={transferDrawerOpen}
        tasks={transferTasks}
        batches={folderBatches}
        onClose={() => setTransferDrawerOpen(false)}
        onCancelTransfer={(transferId) => fileTransfer.cancelTransfer(transferId)}
        onCancelBatch={(batchId) => fileTransfer.cancelFolderBatch(batchId)}
      />
    </div>
  )
}

export default App
