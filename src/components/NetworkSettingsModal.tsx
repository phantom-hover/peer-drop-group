import { useEffect, useState } from 'react'
import {
  Activity,
  CheckCircle2,
  Database,
  Globe,
  HardDrive,
  Loader2,
  Plus,
  Radio,
  RotateCcw,
  Server,
  Trash2,
  X,
  XCircle,
} from 'lucide-react'
import {
  formatByteSize,
  isDirectoryPickerSupported,
  isFileSystemAccessSupported,
} from '../services/fileTransfer.ts'
import { getDefaultNostrRelayUrls } from '../services/p2pRoom.ts'
import { testIceServerConnectivity, type IceServerTestResult } from '../utils/networkStats.ts'
import {
  DEFAULT_STUN_SERVERS,
  clearAllRoomHistories,
  createDefaultNetworkSettings,
  getLocalStorageStats,
  isValidIceServerUrl,
  isValidRelayUrl,
  type CustomIceServer,
  type LocalStorageStats,
  type NetworkSettings,
} from '../utils/storage.ts'

export interface NetworkSettingsModalProps {
  open: boolean
  settings: NetworkSettings
  isInRoom: boolean
  currentGroupName: string | null
  onClose: () => void
  onSaveSettings: (next: NetworkSettings, reconnectNow: boolean) => Promise<void>
  onClearCurrentRoomHistory: () => void
  onNotify: (kind: 'success' | 'error', text: string) => void
}

type SettingsTab = 'ice' | 'relays' | 'storage'

function generateItemId(): string {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.randomUUID) {
    return globalThis.crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function NetworkSettingsModalContent({
  settings,
  isInRoom,
  currentGroupName,
  onClose,
  onSaveSettings,
  onClearCurrentRoomHistory,
  onNotify,
}: Omit<NetworkSettingsModalProps, 'open'>) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('ice')
  const [draft, setDraft] = useState<NetworkSettings>(settings)
  const [saving, setSaving] = useState(false)

  // 新增 ICE 表单
  const [newIceUrl, setNewIceUrl] = useState('')
  const [newIceUser, setNewIceUser] = useState('')
  const [newIceCred, setNewIceCred] = useState('')
  const [iceFormError, setIceFormError] = useState<string | null>(null)
  const [testingIceId, setTestingIceId] = useState<string | null>(null)
  const [iceTestResults, setIceTestResults] = useState<Record<string, IceServerTestResult>>({})

  // 新增 Relay 表单
  const [newRelayUrl, setNewRelayUrl] = useState('')
  const [relayFormError, setRelayFormError] = useState<string | null>(null)

  // 存储统计
  const [storageStats, setStorageStats] = useState<LocalStorageStats>(() => getLocalStorageStats())

  const defaultRelays = getDefaultNostrRelayUrls()
  const fsSupported = isFileSystemAccessSupported()
  const dirPickerSupported = isDirectoryPickerSupported()
  const isSecureContext = typeof window !== 'undefined' && window.isSecureContext

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [saving, onClose])

  const enabledCustomIceCount = draft.iceServers.filter((item) => item.enabled).length

  function handleAddIceServer() {
    const trimmedUrl = newIceUrl.trim()
    if (!isValidIceServerUrl(trimmedUrl)) {
      setIceFormError('请输入有效的 STUN/TURN 地址（以 stun: / stuns: / turn: / turns: 开头）')
      return
    }
    setIceFormError(null)
    const entry: CustomIceServer = {
      id: generateItemId(),
      urls: trimmedUrl,
      ...(newIceUser.trim() ? { username: newIceUser.trim() } : {}),
      ...(newIceCred.trim() ? { credential: newIceCred.trim() } : {}),
      enabled: true,
    }
    setDraft((prev) => ({
      ...prev,
      iceServers: [...prev.iceServers, entry],
    }))
    setNewIceUrl('')
    setNewIceUser('')
    setNewIceCred('')
  }

  function handleToggleIce(id: string) {
    setDraft((prev) => {
      const nextServers = prev.iceServers.map((item) =>
        item.id === id ? { ...item, enabled: !item.enabled } : item,
      )
      const hasAnyEnabled = nextServers.some((item) => item.enabled)
      return {
        ...prev,
        iceServers: nextServers,
        overrideDefaultStun: hasAnyEnabled ? prev.overrideDefaultStun : false,
      }
    })
  }

  function handleDeleteIce(id: string) {
    setDraft((prev) => {
      const nextServers = prev.iceServers.filter((item) => item.id !== id)
      const hasAnyEnabled = nextServers.some((item) => item.enabled)
      return {
        ...prev,
        iceServers: nextServers,
        overrideDefaultStun: hasAnyEnabled ? prev.overrideDefaultStun : false,
      }
    })
  }

  async function handleTestIce(server: CustomIceServer) {
    setTestingIceId(server.id)
    try {
      const result = await testIceServerConnectivity(server)
      setIceTestResults((prev) => ({ ...prev, [server.id]: result }))
    } finally {
      setTestingIceId((prev) => (prev === server.id ? null : prev))
    }
  }

  function handleAddRelay() {
    const trimmed = newRelayUrl.trim()
    if (!isValidRelayUrl(trimmed)) {
      setRelayFormError('请输入有效的 WebSocket Relay 地址（以 wss:// 或 ws:// 开头）')
      return
    }
    if (draft.customRelayUrls.includes(trimmed)) {
      setRelayFormError('该 Relay 地址已在列表中')
      return
    }
    setRelayFormError(null)
    setDraft((prev) => ({
      ...prev,
      customRelayUrls: [...prev.customRelayUrls, trimmed],
    }))
    setNewRelayUrl('')
  }

  function handleRemoveRelay(url: string) {
    setDraft((prev) => ({
      ...prev,
      customRelayUrls: prev.customRelayUrls.filter((item) => item !== url),
    }))
  }

  async function handleSave(reconnectNow: boolean) {
    setSaving(true)
    try {
      await onSaveSettings(draft, reconnectNow)
      onClose()
    } finally {
      setSaving(false)
    }
  }

  function handleResetDefaults() {
    setDraft(createDefaultNetworkSettings())
    setIceTestResults({})
    onNotify('success', '已重置为默认网络配置，请点击保存生效')
  }

  function handleClearAllHistories() {
    const count = clearAllRoomHistories()
    onClearCurrentRoomHistory()
    setStorageStats(getLocalStorageStats())
    onNotify('success', `已清理本机 ${count} 个房间的本地消息历史缓存`)
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!saving) onClose()
      }}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-black/10"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶部标题 */}
        <div className="flex shrink-0 items-center justify-between border-b border-neutral-100 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-50 text-sky-600">
              <Server className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-neutral-900">网络与存储设置</h2>
              <p className="text-[11px] text-neutral-500">
                可选配置自定义 STUN / TURN 穿透节点、Nostr 信令 Relay 与本地缓存管理
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-lg p-1.5 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600"
            aria-label="关闭设置弹窗"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 标签切换栏 */}
        <div className="flex shrink-0 gap-1 border-b border-neutral-100 bg-neutral-50/70 px-5 py-2 text-xs">
          <button
            type="button"
            onClick={() => setActiveTab('ice')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition-colors ${
              activeTab === 'ice'
                ? 'bg-white text-neutral-900 shadow-2xs ring-1 ring-neutral-200/80'
                : 'text-neutral-500 hover:text-neutral-800'
            }`}
          >
            <Globe className="h-3.5 w-3.5 text-[#07c160]" />
            STUN / TURN 节点
            {enabledCustomIceCount > 0 && (
              <span className="rounded-full bg-[#07c160]/15 px-1.5 py-0.2 font-mono text-[10px] text-[#059c4d]">
                {enabledCustomIceCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('relays')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition-colors ${
              activeTab === 'relays'
                ? 'bg-white text-neutral-900 shadow-2xs ring-1 ring-neutral-200/80'
                : 'text-neutral-500 hover:text-neutral-800'
            }`}
          >
            <Radio className="h-3.5 w-3.5 text-sky-600" />
            Nostr Relays
            {draft.customRelayUrls.length > 0 && (
              <span className="rounded-full bg-sky-100 px-1.5 py-0.2 font-mono text-[10px] text-sky-700">
                {draft.customRelayUrls.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('storage')
              setStorageStats(getLocalStorageStats())
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition-colors ${
              activeTab === 'storage'
                ? 'bg-white text-neutral-900 shadow-2xs ring-1 ring-neutral-200/80'
                : 'text-neutral-500 hover:text-neutral-800'
            }`}
          >
            <HardDrive className="h-3.5 w-3.5 text-amber-500" />
            存储与缓存
          </button>
        </div>

        {/* 主内容区 */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {activeTab === 'ice' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/70 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-neutral-700">
                    内置默认公共 STUN 节点（开箱即用）
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      draft.overrideDefaultStun
                        ? 'bg-neutral-200 text-neutral-500'
                        : 'bg-emerald-50 text-emerald-700'
                    }`}
                  >
                    {draft.overrideDefaultStun ? '已被覆盖' : '已启用'}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {DEFAULT_STUN_SERVERS.map((url) => (
                    <span
                      key={url}
                      className="rounded-md border border-neutral-200 bg-white px-2 py-0.5 font-mono text-[10.5px] text-neutral-600"
                    >
                      {url}
                    </span>
                  ))}
                </div>
              </div>

              {/* 添加自定义 STUN/TURN 表单 */}
              <div className="rounded-xl border border-neutral-200 p-4">
                <h3 className="text-xs font-semibold text-neutral-800">
                  添加自定义 STUN / TURN 节点（复杂对称 NAT 或企业内网建议配置 TURN）
                </h3>

                <div className="mt-3 space-y-2.5">
                  <input
                    type="text"
                    value={newIceUrl}
                    onChange={(e) => setNewIceUrl(e.target.value)}
                    placeholder="例如：turn:turn.example.com:3478?transport=tcp 或 stun:stun.miwifi.com:3478"
                    className="w-full rounded-lg border border-neutral-200 px-3 py-2 font-mono text-xs text-neutral-900 outline-none focus:border-[#07c160]"
                  />

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      type="text"
                      value={newIceUser}
                      onChange={(e) => setNewIceUser(e.target.value)}
                      placeholder="Username（TURN 可选）"
                      className="rounded-lg border border-neutral-200 px-3 py-1.5 text-xs text-neutral-900 outline-none focus:border-[#07c160]"
                    />
                    <input
                      type="password"
                      value={newIceCred}
                      onChange={(e) => setNewIceCred(e.target.value)}
                      placeholder="Credential / Password（TURN 可选）"
                      className="rounded-lg border border-neutral-200 px-3 py-1.5 text-xs text-neutral-900 outline-none focus:border-[#07c160]"
                    />
                  </div>

                  {iceFormError && <p className="text-[11px] text-rose-600">{iceFormError}</p>}

                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleAddIceServer}
                      className="inline-flex items-center gap-1 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-800"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      添加节点
                    </button>
                  </div>
                </div>
              </div>

              {/* 已配置的自定义 ICE 列表 */}
              {draft.iceServers.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-neutral-700">
                      自定义 ICE 节点 ({draft.iceServers.length})
                    </h3>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-neutral-600">
                      <input
                        type="checkbox"
                        disabled={enabledCustomIceCount === 0}
                        checked={draft.overrideDefaultStun}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            overrideDefaultStun: e.target.checked,
                          }))
                        }
                        className="h-3.5 w-3.5 rounded accent-[#07c160]"
                      />
                      仅使用自定义节点（覆盖默认 STUN）
                    </label>
                  </div>

                  <ul className="space-y-2">
                    {draft.iceServers.map((server) => {
                      const testRes = iceTestResults[server.id]
                      const isTesting = testingIceId === server.id
                      const isTurn = /^turns?:/i.test(server.urls)

                      return (
                        <li
                          key={server.id}
                          className="rounded-xl border border-neutral-200 bg-white p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <input
                                type="checkbox"
                                checked={server.enabled}
                                onChange={() => handleToggleIce(server.id)}
                                className="h-3.5 w-3.5 shrink-0 rounded accent-[#07c160]"
                              />
                              <span
                                className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                  isTurn
                                    ? 'bg-amber-50 text-amber-700 ring-1 ring-amber-200'
                                    : 'bg-sky-50 text-sky-700 ring-1 ring-sky-200'
                                }`}
                              >
                                {isTurn ? 'TURN' : 'STUN'}
                              </span>
                              <span className="truncate font-mono text-xs text-neutral-800">
                                {server.urls}
                              </span>
                              {server.username && (
                                <span className="shrink-0 text-[10px] text-neutral-400">
                                  ({server.username})
                                </span>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isTesting}
                                onClick={() => void handleTestIce(server)}
                                className="inline-flex items-center gap-1 rounded-md border border-neutral-200 px-2 py-1 text-[11px] font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
                              >
                                {isTesting ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Activity className="h-3 w-3 text-[#07c160]" />
                                )}
                                测速
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteIce(server.id)}
                                className="rounded-md p-1 text-neutral-400 hover:bg-rose-50 hover:text-rose-600"
                                title="删除节点"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>

                          {testRes && (
                            <div
                              className={`mt-2 flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] ${
                                testRes.ok
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-rose-50 text-rose-700'
                              }`}
                            >
                              {testRes.ok ? (
                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                              ) : (
                                <XCircle className="h-3.5 w-3.5 shrink-0" />
                              )}
                              <span>{testRes.message}</span>
                            </div>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}

          {activeTab === 'relays' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-neutral-200 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-neutral-800">
                      Relay 并发冗余数量
                    </h3>
                    <p className="mt-0.5 text-[11px] text-neutral-500">
                      同时接入多个 Nostr Relay 提高弱网发现成功率（默认 6）
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="range"
                      min={1}
                      max={12}
                      value={draft.relayRedundancy}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          relayRedundancy: Number(e.target.value),
                        }))
                      }
                      className="w-24 accent-[#07c160]"
                    />
                    <span className="w-6 text-right font-mono text-xs font-semibold text-neutral-900">
                      {draft.relayRedundancy}
                    </span>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-neutral-200 p-4">
                <h3 className="text-xs font-semibold text-neutral-800">
                  自定义 Nostr 信令 Relay（留空则使用默认公共列表）
                </h3>
                <div className="mt-2.5 flex gap-2">
                  <input
                    type="text"
                    value={newRelayUrl}
                    onChange={(e) => setNewRelayUrl(e.target.value)}
                    placeholder="wss://relay.damus.io"
                    className="min-w-0 flex-1 rounded-lg border border-neutral-200 px-3 py-1.5 font-mono text-xs text-neutral-900 outline-none focus:border-[#07c160]"
                  />
                  <button
                    type="button"
                    onClick={handleAddRelay}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-800"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    添加
                  </button>
                </div>
                {relayFormError && (
                  <p className="mt-1.5 text-[11px] text-rose-600">{relayFormError}</p>
                )}

                {draft.customRelayUrls.length > 0 && (
                  <ul className="mt-3 space-y-1.5">
                    {draft.customRelayUrls.map((url) => (
                      <li
                        key={url}
                        className="flex items-center justify-between rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-1.5"
                      >
                        <span className="truncate font-mono text-xs text-neutral-700">{url}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveRelay(url)}
                          className="ml-2 text-neutral-400 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/70 p-3.5">
                <span className="text-xs font-semibold text-neutral-700">
                  内置默认公共 Nostr Relays ({defaultRelays.length})
                </span>
                <div className="mt-2 flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
                  {defaultRelays.map((url) => (
                    <span
                      key={url}
                      className="rounded-md border border-neutral-200 bg-white px-2 py-0.5 font-mono text-[10.5px] text-neutral-500"
                    >
                      {url}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'storage' && (
            <div className="space-y-4">
              {/* 浏览器落盘能力检测 */}
              <div className="rounded-xl border border-neutral-200 p-4">
                <h3 className="text-xs font-semibold text-neutral-800">
                  浏览器大文件存储引擎能力
                </h3>
                <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <div className="rounded-lg border border-neutral-200/80 bg-neutral-50/70 p-3">
                    <div className="text-[11px] text-neutral-500">安全上下文 (HTTPS)</div>
                    <div
                      className={`mt-1 text-xs font-semibold ${
                        isSecureContext ? 'text-[#059c4d]' : 'text-rose-600'
                      }`}
                    >
                      {isSecureContext ? '已启用 (支持 WebCrypto)' : '非安全上下文'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-neutral-200/80 bg-neutral-50/70 p-3">
                    <div className="text-[11px] text-neutral-500">单文件流式直写</div>
                    <div
                      className={`mt-1 text-xs font-semibold ${
                        fsSupported ? 'text-[#059c4d]' : 'text-amber-600'
                      }`}
                    >
                      {fsSupported ? '支持 (20GB+ 零堆积)' : 'Blob 内存降级'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-neutral-200/80 bg-neutral-50/70 p-3">
                    <div className="text-[11px] text-neutral-500">文件夹批量落盘</div>
                    <div
                      className={`mt-1 text-xs font-semibold ${
                        dirPickerSupported ? 'text-[#059c4d]' : 'text-amber-600'
                      }`}
                    >
                      {dirPickerSupported ? '支持目录直写' : '逐文件下载队列'}
                    </div>
                  </div>
                </div>
              </div>

              {/* 本地 localStorage 缓存统计 */}
              <div className="rounded-xl border border-neutral-200 p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-neutral-800">
                    <Database className="h-3.5 w-3.5 text-neutral-500" />
                    本地浏览器缓存（localStorage）
                  </div>
                  <span className="font-mono text-xs font-semibold text-neutral-700">
                    共 {formatByteSize(storageStats.totalBytes)}
                  </span>
                </div>

                <div className="mt-3 space-y-1.5 text-xs text-neutral-600">
                  <div className="flex justify-between">
                    <span>身份密钥存储</span>
                    <span className="font-mono">{formatByteSize(storageStats.identityBytes)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>群聊历史缓存（{storageStats.historyRoomCount} 个房间）</span>
                    <span className="font-mono">{formatByteSize(storageStats.historyBytes)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>最近小组（{storageStats.recentGroupCount} 个）与网络配置</span>
                    <span className="font-mono">{formatByteSize(storageStats.settingsBytes)}</span>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap gap-2 border-t border-neutral-100 pt-3">
                  {isInRoom && (
                    <button
                      type="button"
                      onClick={() => {
                        onClearCurrentRoomHistory()
                        setStorageStats(getLocalStorageStats())
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      清空当前小组历史缓存
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleClearAllHistories}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    清空全部历史消息缓存
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-neutral-100 bg-neutral-50/70 px-5 py-3.5">
          <button
            type="button"
            onClick={handleResetDefaults}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            恢复默认配置
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="rounded-xl border border-neutral-200 bg-white px-3.5 py-2 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave(false)}
              className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
            >
              仅保存
            </button>
            {isInRoom && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave(true)}
                className="rounded-xl bg-[#07c160] px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#06ad56] disabled:opacity-50"
                title={`保存设置并重新连接到「${currentGroupName ?? ''}」以立即应用`}
              >
                {saving ? '重连中...' : '保存并重连生效'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export function NetworkSettingsModal({ open, ...props }: NetworkSettingsModalProps) {
  if (!open) return null
  return <NetworkSettingsModalContent {...props} />
}
