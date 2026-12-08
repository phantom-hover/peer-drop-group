import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import {
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  LogIn,
  LogOut,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  Upload,
  UserCheck,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react'
import {
  AVATAR_COLOR_PALETTE,
  createLocalIdentity,
  exportIdentity,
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
} from './types/protocol.ts'

function formatTime(timestamp: number): string {
  const date = new Date(timestamp)
  return date.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function getAvatarLabel(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return '?'
  return Array.from(trimmed)[0]?.toUpperCase() ?? '?'
}

function getStatusBadge(status: RoomConnectionState['status']): {
  label: string
  className: string
} {
  switch (status) {
    case 'connected':
      return {
        label: '已连接',
        className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      }
    case 'connecting':
      return {
        label: '连接中...',
        className: 'bg-amber-50 text-amber-700 border-amber-200',
      }
    case 'reconnecting':
      return {
        label: '重连中...',
        className: 'bg-amber-50 text-amber-700 border-amber-200',
      }
    case 'error':
      return {
        label: '连接异常',
        className: 'bg-rose-50 text-rose-700 border-rose-200',
      }
    default:
      return {
        label: '未加入',
        className: 'bg-neutral-100 text-neutral-600 border-neutral-200',
      }
  }
}

function App() {
  // 本地身份状态
  const [identity, setIdentity] = useState<LocalIdentity | null>(null)
  const [identityLoading, setIdentityLoading] = useState(true)
  const [nicknameInput, setNicknameInput] = useState('')
  const [savingProfile, setSavingProfile] = useState(false)

  // 密钥导入/导出状态
  const [showKeyPanel, setShowKeyPanel] = useState(false)
  const [keyTab, setKeyTab] = useState<'export' | 'import'>('export')
  const [importText, setImportText] = useState('')
  const [importingKey, setImportingKey] = useState(false)
  const [regeneratingKey, setRegeneratingKey] = useState(false)
  const [copiedField, setCopiedField] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)

  // 房间表单与 P2P 状态
  const [groupNameInput, setGroupNameInput] = useState('dev-test-group')
  const [passwordInput, setPasswordInput] = useState('123456')
  const [showPassword, setShowPassword] = useState(false)
  const [joiningRoom, setJoiningRoom] = useState(false)
  const [connectionState, setConnectionState] = useState<RoomConnectionState>(() =>
    p2pRoom.getConnectionState(),
  )
  const [peers, setPeers] = useState<PeerIdentity[]>(() => p2pRoom.getPeers())
  const [messages, setMessages] = useState<ChatMessage[]>(() => p2pRoom.getMessages())

  // 聊天输入状态
  const [draftMessage, setDraftMessage] = useState('')
  const [sendingMessage, setSendingMessage] = useState(false)

  const messageEndRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const exportedKeyJson = useMemo(() => {
    if (!identity) return ''
    try {
      return exportIdentity(identity)
    } catch {
      return ''
    }
  }, [identity])

  const isInRoom = connectionState.status !== 'idle' && connectionState.roomId !== null
  const statusBadge = getStatusBadge(connectionState.status)
  const unverifiedPeerCount = Math.max(0, connectionState.peerCount - peers.length)

  function showToast(kind: 'success' | 'error', text: string) {
    setNotice({ kind, text })
  }

  // 初始化本地 ECDSA 身份
  useEffect(() => {
    let active = true
    getOrCreateLocalIdentity()
      .then((loaded) => {
        if (!active) return
        setIdentity(loaded)
        setNicknameInput(loaded.nickname)
      })
      .catch((err) => {
        if (!active) return
        showToast('error', err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (active) setIdentityLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  // 订阅 P2P 房间状态、在线成员与群聊消息
  useEffect(() => {
    const unsubConn = p2pRoom.onConnectionStateChange(setConnectionState)
    const unsubPeers = p2pRoom.onPeersChange(setPeers)
    const unsubMsgs = p2pRoom.onMessagesChange(setMessages)

    return () => {
      unsubConn()
      unsubPeers()
      unsubMsgs()
    }
  }, [])

  // 收到或发送新消息时自动滚至底部
  useEffect(() => {
    messageEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages.length])

  async function handleCopy(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedField(label)
      setTimeout(() => {
        setCopiedField((prev) => (prev === label ? null : prev))
      }, 1800)
    } catch {
      showToast('error', '复制到剪贴板失败，请手动选中复制')
    }
  }

  async function handleSaveNickname(e: FormEvent) {
    e.preventDefault()
    if (!identity) return
    setSavingProfile(true)
    try {
      const updated = await updateLocalIdentityProfile({ nickname: nicknameInput })
      setIdentity(updated)
      setNicknameInput(updated.nickname)
      await p2pRoom.updateLocalIdentity(updated)
      showToast('success', `昵称已更新为「${updated.nickname}」`)
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err))
    } finally {
      setSavingProfile(false)
    }
  }

  async function handleSelectAvatarColor(color: string) {
    if (!identity || identity.avatarColor === color) return
    try {
      const updated = await updateLocalIdentityProfile({ avatarColor: color })
      setIdentity(updated)
      await p2pRoom.updateLocalIdentity(updated)
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err))
    }
  }

  function handleDownloadKeyFile() {
    if (!identity || !exportedKeyJson) return
    const blob = new Blob([exportedKeyJson], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `peerdrop-identity-${identity.id.slice(0, 8)}.json`
    link.click()
    URL.revokeObjectURL(url)
    showToast('success', '身份密钥文件已开始下载，请妥善保管私钥')
  }

  async function handleImportKeyFile(file: File | undefined) {
    if (!file) return
    try {
      const text = await file.text()
      setImportText(text)
      setKeyTab('import')
      showToast('success', `已读取文件「${file.name}」，请点击“确认导入密钥”生效`)
    } catch {
      showToast('error', '读取密钥文件失败')
    }
  }

  async function handleImportKey() {
    setImportingKey(true)
    try {
      const imported = await importIdentity(importText)
      setIdentity(imported)
      setNicknameInput(imported.nickname)
      setImportText('')
      await p2pRoom.updateLocalIdentity(imported)
      showToast('success', `已导入身份「${imported.nickname}」(${imported.id})`)
      setShowKeyPanel(false)
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err))
    } finally {
      setImportingKey(false)
    }
  }

  async function handleRegenerateIdentity() {
    setRegeneratingKey(true)
    try {
      const fresh = await createLocalIdentity()
      setIdentity(fresh)
      setNicknameInput(fresh.nickname)
      await p2pRoom.updateLocalIdentity(fresh)
      showToast('success', `已生成全新本地身份：${fresh.nickname} (${fresh.id})`)
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err))
    } finally {
      setRegeneratingKey(false)
    }
  }

  async function handleJoinRoom(e: FormEvent) {
    e.preventDefault()
    if (!identity) {
      showToast('error', '本地身份尚未初始化完成')
      return
    }
    setJoiningRoom(true)
    setNotice(null)
    try {
      const state = await p2pRoom.join(groupNameInput, passwordInput, { identity })
      showToast('success', `已进入小组「${state.groupName}」，正在通过 Nostr 发现成员`)
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err))
    } finally {
      setJoiningRoom(false)
    }
  }

  async function handleLeaveRoom() {
    await p2pRoom.leave()
    showToast('success', '已离开当前小组房间')
  }

  async function submitChatMessage() {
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

  async function handleSendSubmit(e: FormEvent) {
    e.preventDefault()
    await submitChatMessage()
  }

  function handleMessageKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void submitChatMessage()
    }
  }

  async function handleManualHistorySync() {
    if (!isInRoom) return
    await p2pRoom.requestHistorySync()
    showToast('success', '已向在线成员发起历史消息同步请求')
  }

  return (
    <div className="flex h-screen flex-col bg-neutral-100 text-neutral-900">
      {/* 顶部全局提示栏 */}
      <header className="flex shrink-0 items-center justify-between border-b border-neutral-200 bg-white px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-600 text-white">
            <ShieldCheck className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-sm font-semibold leading-tight text-neutral-900">
              PeerDrop Group
            </h1>
            <p className="text-xs text-neutral-500">
              P2P 身份认证与群组联调面板（Nostr + WebRTC + ECDSA）
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${statusBadge.className}`}
          >
            {connectionState.status === 'connected' ? (
              <Wifi className="h-3.5 w-3.5" />
            ) : (
              <WifiOff className="h-3.5 w-3.5" />
            )}
            {statusBadge.label}
          </span>
          {isInRoom && (
            <span className="hidden rounded-full border border-neutral-200 bg-neutral-50 px-2.5 py-1 text-xs text-neutral-600 sm:inline-flex">
              Relays: {connectionState.connectedRelays}/{connectionState.totalRelays}
            </span>
          )}
        </div>
      </header>

      {notice && (
        <div
          className={`flex shrink-0 items-center justify-between border-b px-4 py-2 text-xs ${
            notice.kind === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-700'
              : 'border-emerald-200 bg-emerald-50 text-emerald-700'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="ml-4 font-medium underline hover:opacity-80"
          >
            关闭
          </button>
        </div>
      )}

      {/* 双栏主体 */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* 左侧栏：本地身份 + 加入房间 + 在线成员 */}
        <aside className="flex w-full shrink-0 flex-col gap-3 overflow-y-auto border-b border-neutral-200 bg-neutral-50 p-3 md:w-84 md:border-r md:border-b-0">
          {/* 1. 本地身份卡片 */}
          <section className="rounded-xl border border-neutral-200 bg-white p-3.5 shadow-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">
                本地身份（ECDSA P-256）
              </h2>
              <button
                type="button"
                onClick={() => setShowKeyPanel((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded-md border border-neutral-200 px-2 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
              >
                <KeyRound className="h-3.5 w-3.5 text-emerald-600" />
                {showKeyPanel ? '收起密钥' : '导入/导出'}
              </button>
            </div>

            {identityLoading || !identity ? (
              <p className="mt-3 text-xs text-neutral-500">正在生成/加载本地密钥身份...</p>
            ) : (
              <>
                <div className="mt-3 flex items-center gap-3">
                  <div
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white"
                    style={{ backgroundColor: identity.avatarColor }}
                  >
                    {getAvatarLabel(identity.nickname)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-neutral-900">
                      {identity.nickname}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1 text-xs text-neutral-500">
                      <span className="font-mono">ID: {identity.id}</span>
                      <button
                        type="button"
                        onClick={() => void handleCopy('identityId', identity.id)}
                        className="rounded p-0.5 hover:bg-neutral-100"
                        title="复制公钥指纹 ID"
                      >
                        {copiedField === 'identityId' ? (
                          <Check className="h-3 w-3 text-emerald-600" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                {/* 昵称设置 */}
                <form onSubmit={handleSaveNickname} className="mt-3 flex gap-1.5">
                  <input
                    type="text"
                    value={nicknameInput}
                    onChange={(e) => setNicknameInput(e.target.value)}
                    maxLength={32}
                    placeholder="输入昵称"
                    className="min-w-0 flex-1 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs outline-none focus:border-emerald-500"
                  />
                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="rounded-lg bg-neutral-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
                  >
                    {savingProfile ? '保存中' : '改昵称'}
                  </button>
                </form>

                {/* 头像色快速选择 */}
                <div className="mt-2.5 flex items-center gap-1.5">
                  {AVATAR_COLOR_PALETTE.map((color) => (
                    <button
                      key={color}
                      type="button"
                      onClick={() => void handleSelectAvatarColor(color)}
                      className={`h-4 w-4 rounded-full transition-transform ${
                        identity.avatarColor === color
                          ? 'scale-110 ring-2 ring-neutral-900 ring-offset-1'
                          : 'opacity-80 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: color }}
                      title={`切换头像色 ${color}`}
                    />
                  ))}
                </div>

                {/* 密钥导入/导出面板 */}
                {showKeyPanel && (
                  <div className="mt-3 rounded-lg border border-neutral-200 bg-neutral-50 p-2.5">
                    <div className="flex items-center gap-1 rounded-md bg-neutral-200/70 p-0.5 text-xs">
                      <button
                        type="button"
                        onClick={() => setKeyTab('export')}
                        className={`flex-1 rounded py-1 font-medium ${
                          keyTab === 'export'
                            ? 'bg-white text-neutral-900 shadow-xs'
                            : 'text-neutral-600 hover:text-neutral-900'
                        }`}
                      >
                        导出密钥
                      </button>
                      <button
                        type="button"
                        onClick={() => setKeyTab('import')}
                        className={`flex-1 rounded py-1 font-medium ${
                          keyTab === 'import'
                            ? 'bg-white text-neutral-900 shadow-xs'
                            : 'text-neutral-600 hover:text-neutral-900'
                        }`}
                      >
                        导入密钥
                      </button>
                    </div>

                    {keyTab === 'export' ? (
                      <div className="mt-2 space-y-2">
                        <textarea
                          readOnly
                          rows={5}
                          value={exportedKeyJson}
                          className="w-full rounded-md border border-neutral-200 bg-white p-2 font-mono text-[11px] text-neutral-700 outline-none"
                        />
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleCopy('exportKey', exportedKeyJson)}
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded-md border border-neutral-200 bg-white px-2 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
                          >
                            {copiedField === 'exportKey' ? (
                              <Check className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            {copiedField === 'exportKey' ? '已复制' : '复制 JSON'}
                          </button>
                          <button
                            type="button"
                            onClick={handleDownloadKeyFile}
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded-md border border-neutral-200 bg-white px-2 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
                          >
                            <Download className="h-3.5 w-3.5" />
                            下载备份
                          </button>
                        </div>
                        <button
                          type="button"
                          disabled={regeneratingKey}
                          onClick={() => void handleRegenerateIdentity()}
                          className="inline-flex w-full items-center justify-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          {regeneratingKey ? '生成中...' : '重新生成新身份（覆盖本地）'}
                        </button>
                      </div>
                    ) : (
                      <div className="mt-2 space-y-2">
                        <textarea
                          rows={5}
                          value={importText}
                          onChange={(e) => setImportText(e.target.value)}
                          placeholder="粘贴之前导出的 JSON 密钥文本，或从本地文件导入..."
                          className="w-full rounded-md border border-neutral-200 bg-white p-2 font-mono text-[11px] text-neutral-700 outline-none focus:border-emerald-500"
                        />
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept=".json,application/json"
                          className="hidden"
                          onChange={(e) => {
                            void handleImportKeyFile(e.target.files?.[0])
                            e.target.value = ''
                          }}
                        />
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            className="inline-flex items-center justify-center gap-1 rounded-md border border-neutral-200 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
                          >
                            <Upload className="h-3.5 w-3.5" />
                            选文件
                          </button>
                          <button
                            type="button"
                            disabled={importingKey || !importText.trim()}
                            onClick={() => void handleImportKey()}
                            className="flex-1 rounded-md bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            {importingKey ? '验证导入中...' : '确认导入密钥'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </section>

          {/* 2. 加入小组房间 */}
          <section className="rounded-xl border border-neutral-200 bg-white p-3.5 shadow-xs">
            <h2 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">
              小组连接（SHA-256 派生房间）
            </h2>

            <form onSubmit={handleJoinRoom} className="mt-2.5 space-y-2">
              <div>
                <label className="mb-1 block text-xs text-neutral-600">小组名</label>
                <input
                  type="text"
                  value={groupNameInput}
                  onChange={(e) => setGroupNameInput(e.target.value)}
                  placeholder="例如：design-team"
                  className="w-full rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs text-neutral-600">小组密码</label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="输入房间口令"
                    className="w-full rounded-lg border border-neutral-200 py-1.5 pr-8 pl-2.5 text-xs outline-none focus:border-emerald-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute top-1/2 right-2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700"
                    title={showPassword ? '隐藏密码' : '显示密码'}
                  >
                    {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>

              <div className="flex gap-1.5 pt-1">
                <button
                  type="submit"
                  disabled={joiningRoom || !identity}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  {joiningRoom ? '连接中...' : isInRoom ? '切换房间' : '加入房间'}
                </button>
                {isInRoom && (
                  <button
                    type="button"
                    onClick={() => void handleLeaveRoom()}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    离开
                  </button>
                )}
              </div>
            </form>

            {connectionState.lastError && (
              <p className="mt-2 rounded-md border border-rose-200 bg-rose-50 px-2 py-1.5 text-[11px] text-rose-700">
                {connectionState.lastError}
              </p>
            )}
          </section>

          {/* 3. 在线成员列表 */}
          <section className="flex min-h-40 flex-1 flex-col rounded-xl border border-neutral-200 bg-white p-3.5 shadow-xs">
            <div className="flex items-center justify-between">
              <h2 className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-neutral-500 uppercase">
                <Users className="h-3.5 w-3.5" />
                在线成员
              </h2>
              <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-medium text-neutral-700">
                {isInRoom ? peers.length + 1 : 0} 人
              </span>
            </div>

            {!isInRoom ? (
              <p className="mt-4 text-center text-xs text-neutral-400">
                加入小组后可实时发现同组在线成员
              </p>
            ) : (
              <ul className="mt-2.5 space-y-2 overflow-y-auto">
                {/* 本机成员 */}
                {identity && (
                  <li className="flex items-center gap-2.5 rounded-lg border border-emerald-100 bg-emerald-50/50 px-2.5 py-2">
                    <div
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white"
                      style={{ backgroundColor: identity.avatarColor }}
                    >
                      {getAvatarLabel(identity.nickname)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-neutral-900">
                          {identity.nickname}
                        </span>
                        <span className="shrink-0 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                          我
                        </span>
                      </div>
                      <div className="truncate font-mono text-[10px] text-neutral-500">
                        ID {identity.id.slice(0, 8)} · Peer{' '}
                        {connectionState.selfPeerId?.slice(0, 8) ?? '...'}
                      </div>
                    </div>
                  </li>
                )}

                {/* 已验签的远端成员 */}
                {peers.map((peer) => (
                  <li
                    key={peer.peerId}
                    className="flex items-center gap-2.5 rounded-lg border border-neutral-200 px-2.5 py-2"
                  >
                    <div
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white"
                      style={{ backgroundColor: peer.avatarColor }}
                    >
                      {getAvatarLabel(peer.nickname)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <span className="truncate text-xs font-medium text-neutral-900">
                          {peer.nickname}
                        </span>
                        <span title="ECDSA 身份已验签">
                          <UserCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                        </span>
                      </div>
                      <div className="truncate font-mono text-[10px] text-neutral-500">
                        ID {peer.id.slice(0, 8)} · Peer {peer.peerId.slice(0, 8)}
                      </div>
                    </div>
                  </li>
                ))}

                {unverifiedPeerCount > 0 && (
                  <li className="rounded-lg border border-dashed border-amber-200 bg-amber-50/70 px-2.5 py-1.5 text-[11px] text-amber-700">
                    检测到 {unverifiedPeerCount} 个新节点接入，正在交换并校验 ECDSA 身份签名...
                  </li>
                )}

                {peers.length === 0 && unverifiedPeerCount === 0 && (
                  <li className="py-3 text-center text-xs text-neutral-400">
                    暂无其他成员在线，可在另一窗口输入相同小组名与密码测试联调
                  </li>
                )}
              </ul>
            )}
          </section>
        </aside>

        {/* 右侧主区：群聊留言板 */}
        <main className="flex min-h-0 flex-1 flex-col bg-white">
          {/* 房间信息顶栏 */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-neutral-200 px-4 py-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-emerald-600" />
                <h2 className="truncate text-sm font-semibold text-neutral-900">
                  {isInRoom ? connectionState.groupName : '尚未加入任何小组'}
                </h2>
              </div>
              {connectionState.roomId && (
                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-neutral-500">
                  <span className="font-mono">
                    RoomHash: {connectionState.roomId.slice(0, 16)}...
                    {connectionState.roomId.slice(-8)}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopy('roomId', connectionState.roomId ?? '')}
                    className="rounded p-0.5 hover:bg-neutral-100"
                    title="复制完整派生 Room ID"
                  >
                    {copiedField === 'roomId' ? (
                      <Check className="h-3 w-3 text-emerald-600" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>
                </div>
              )}
            </div>

            {isInRoom && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleManualHistorySync()}
                  className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
                  title="向当前在线成员拉取缺失历史留言"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  同步历史
                </button>
                <button
                  type="button"
                  onClick={() => {
                    p2pRoom.clearCurrentRoomHistory()
                    showToast('success', '已清空本机该房间历史缓存')
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-50"
                  title="清空本机缓存以验证新成员历史同步"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  清缓存
                </button>
              </div>
            )}
          </div>

          {/* 群聊消息时间线 */}
          <div className="flex-1 overflow-y-auto bg-neutral-50/70 px-4 py-4">
            {!isInRoom ? (
              <div className="flex h-full flex-col items-center justify-center text-center text-neutral-400">
                <MessageSquare className="mb-2 h-9 w-9 text-neutral-300" />
                <p className="text-sm font-medium text-neutral-600">
                  请在左侧输入小组名与密码加入房间
                </p>
                <p className="mt-1 max-w-sm text-xs text-neutral-400">
                  相同小组名与密码将通过 SHA-256 派生出一致的房间 ID；所有群聊留言均附带 ECDSA
                  签名并在新成员加入时自动增量同步历史记录。
                </p>
              </div>
            ) : messages.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-center text-neutral-400">
                <p className="text-sm text-neutral-500">暂无群留言</p>
                <p className="mt-1 text-xs">
                  发一条消息测试广播；随后打开另一个标签页加入同一小组即可观察自动历史同步。
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {messages.map((msg) => {
                  const isSelf = identity?.id === msg.senderId
                  return (
                    <div
                      key={msg.id}
                      className={`flex gap-2.5 ${isSelf ? 'flex-row-reverse' : 'flex-row'}`}
                    >
                      <div
                        className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white"
                        style={{ backgroundColor: msg.senderAvatarColor }}
                        title={`${msg.senderName} (${msg.senderId})`}
                      >
                        {getAvatarLabel(msg.senderName)}
                      </div>

                      <div
                        className={`flex max-w-[75%] flex-col ${
                          isSelf ? 'items-end' : 'items-start'
                        }`}
                      >
                        <div className="mb-1 flex items-center gap-1.5 text-[11px] text-neutral-500">
                          <span className="font-medium text-neutral-700">{msg.senderName}</span>
                          <span className="font-mono text-[10px] text-neutral-400">
                            {msg.senderId.slice(0, 6)}
                          </span>
                          <span>{formatTime(msg.timestamp)}</span>
                          <span
                            className="inline-flex items-center gap-0.5 text-[10px] text-emerald-600"
                            title={`ECDSA 签名已验证: ${msg.signature.slice(0, 16)}...`}
                          >
                            <ShieldCheck className="h-3 w-3" />
                            已验签
                          </span>
                        </div>

                        <div
                          className={`rounded-2xl px-3.5 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap shadow-xs ${
                            isSelf
                              ? 'rounded-tr-sm bg-emerald-600 text-white'
                              : 'rounded-tl-sm border border-neutral-200 bg-white text-neutral-900'
                          }`}
                        >
                          {msg.content}
                        </div>
                      </div>
                    </div>
                  )
                })}
                <div ref={messageEndRef} />
              </div>
            )}
          </div>

          {/* 底部消息发送框 */}
          <form
            onSubmit={handleSendSubmit}
            className="shrink-0 border-t border-neutral-200 bg-white p-3"
          >
            <div className="flex items-end gap-2">
              <textarea
                rows={2}
                value={draftMessage}
                onChange={(e) => setDraftMessage(e.target.value)}
                onKeyDown={handleMessageKeyDown}
                disabled={!isInRoom || sendingMessage}
                placeholder={
                  isInRoom
                    ? '输入群留言（Enter 发送，Shift + Enter 换行）...'
                    : '请先加入小组房间后再发送消息'
                }
                className="min-h-11 flex-1 resize-none rounded-xl border border-neutral-200 px-3 py-2 text-sm outline-none focus:border-emerald-500 disabled:bg-neutral-50 disabled:text-neutral-400"
              />
              <button
                type="submit"
                disabled={!isInRoom || sendingMessage || !draftMessage.trim()}
                className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                {sendingMessage ? '发送中' : '发送'}
              </button>
            </div>
          </form>
        </main>
      </div>
    </div>
  )
}

export default App
