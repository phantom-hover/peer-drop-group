import { useMemo, useState } from 'react'
import {
  AlertCircle,
  Loader2,
  LogOut,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react'
import type { LocalIdentity, PeerIdentity, RoomConnectionState } from '../types/protocol.ts'
import { formatRelativeTime, getAvatarLabel } from '../utils/format.ts'
import type { RoomNetworkTelemetry } from '../utils/networkStats.ts'
import type { RecentGroupRecord } from '../utils/storage.ts'

export interface GroupSidebarProps {
  identity: LocalIdentity | null
  connectionState: RoomConnectionState
  peers: PeerIdentity[]
  recentGroups: RecentGroupRecord[]
  joiningRoomId: string | null
  telemetry: RoomNetworkTelemetry
  onOpenJoinModal: () => void
  onQuickReconnect: (group: RecentGroupRecord) => void
  onRemoveRecentGroup: (roomId: string) => void
  onLeaveRoom: () => void
}

const GROUP_BADGE_COLORS = [
  '#07c160',
  '#2563eb',
  '#0d9488',
  '#4f46e5',
  '#d97706',
  '#0284c7',
  '#7c3aed',
  '#db2777',
] as const

function getGroupColor(roomId: string): string {
  let hash = 0
  for (let i = 0; i < roomId.length; i += 1) {
    hash = (hash * 31 + roomId.charCodeAt(i)) >>> 0
  }
  return GROUP_BADGE_COLORS[hash % GROUP_BADGE_COLORS.length]!
}

export function GroupSidebar({
  identity,
  connectionState,
  peers,
  recentGroups,
  joiningRoomId,
  telemetry,
  onOpenJoinModal,
  onQuickReconnect,
  onRemoveRecentGroup,
  onLeaveRoom,
}: GroupSidebarProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const isInRoom = connectionState.status !== 'idle' && connectionState.roomId !== null
  const unverifiedPeerCount = Math.max(0, connectionState.peerCount - peers.length)

  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return recentGroups
    return recentGroups.filter(
      (g) =>
        g.groupName.toLowerCase().includes(q) ||
        (g.lastMessagePreview?.toLowerCase().includes(q) ?? false),
    )
  }, [recentGroups, searchQuery])

  const filteredPeers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return peers
    return peers.filter(
      (peer) =>
        peer.nickname.toLowerCase().includes(q) || peer.id.toLowerCase().includes(q),
    )
  }, [peers, searchQuery])

  return (
    <aside className="flex h-full w-full flex-col border-r border-neutral-200/90 bg-[#f7f7f7] md:w-72 lg:w-80">
      {/* 顶部搜索栏 + 新建/加入小组快捷入口 */}
      <div className="shrink-0 border-b border-neutral-200/80 bg-[#f7f7f7] px-3 pt-3 pb-2.5">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索小组或成员"
              className="h-8 w-full rounded-md border border-transparent bg-[#e8e8e8]/90 pr-7 pl-8 text-xs text-neutral-800 placeholder:text-neutral-400 outline-none transition-colors focus:border-[#07c160]/50 focus:bg-white"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-neutral-400 hover:text-neutral-600"
                aria-label="清空搜索"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onOpenJoinModal}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-[#07c160] px-2.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-[#06ad56] active:scale-[0.98]"
            title="新建或加入 P2P 加密小组"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建/加入</span>
          </button>
        </div>

        {connectionState.lastError && (
          <div className="mt-2 flex items-start gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
            <span className="leading-snug">{connectionState.lastError}</span>
          </div>
        )}
      </div>

      {/* 上半部分：最近加入的小组列表（支持一键重连，无需重输密码） */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 items-center justify-between px-3.5 pt-2.5 pb-1.5">
          <span className="text-[11px] font-semibold tracking-wide text-neutral-500">
            最近小组 ({recentGroups.length})
          </span>
          {recentGroups.length > 0 && (
            <span className="text-[10px] text-neutral-400">点击一键重连</span>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {filteredGroups.length === 0 ? (
            <div className="mx-1 mt-2 rounded-xl border border-dashed border-neutral-300/90 bg-white/70 px-4 py-6 text-center">
              <p className="text-xs font-medium text-neutral-600">
                {searchQuery ? '未找到匹配的小组' : '暂无最近加入的小组'}
              </p>
              {!searchQuery && (
                <>
                  <p className="mt-1 text-[11px] leading-relaxed text-neutral-400">
                    输入相同小组名与密码即可通过 Nostr + WebRTC 直连建群，加入后自动保存本地快捷入口。
                  </p>
                  <button
                    type="button"
                    onClick={onOpenJoinModal}
                    className="mt-3 inline-flex items-center gap-1 rounded-lg bg-[#07c160] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#06ad56]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新建 / 加入小组
                  </button>
                </>
              )}
            </div>
          ) : (
            <ul className="space-y-1">
              {filteredGroups.map((group) => {
                const isCurrent = isInRoom && connectionState.roomId === group.roomId
                const isJoiningThis = joiningRoomId === group.roomId
                const timestamp = group.lastMessageAt ?? group.lastJoinedAt

                return (
                  <li key={group.roomId} className="group relative">
                    <button
                      type="button"
                      disabled={isJoiningThis}
                      onClick={() => {
                        if (!isCurrent) {
                          onQuickReconnect(group)
                        }
                      }}
                      className={`relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left transition-colors ${
                        isCurrent
                          ? 'bg-[#e5e7eb]/90 text-neutral-900'
                          : 'text-neutral-800 hover:bg-[#ececec]'
                      }`}
                    >
                      {isCurrent && (
                        <span className="absolute top-2 bottom-2 left-0 w-[3px] rounded-r-full bg-[#07c160]" />
                      )}

                      {/* 小组方形头像 */}
                      <div className="relative shrink-0">
                        <div
                          className="flex h-10 w-10 items-center justify-center rounded-lg text-sm font-semibold text-white shadow-2xs"
                          style={{ backgroundColor: getGroupColor(group.roomId) }}
                        >
                          {isJoiningThis ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            getAvatarLabel(group.groupName)
                          )}
                        </div>
                        {isCurrent && (
                          <span
                            className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#e5e7eb] ${
                              connectionState.status === 'connected'
                                ? 'bg-[#07c160]'
                                : connectionState.status === 'error'
                                  ? 'bg-rose-500'
                                  : 'bg-amber-400 animate-pulse'
                            }`}
                          />
                        )}
                      </div>

                      {/* 小组名与摘要 */}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate text-[13px] font-medium text-neutral-900">
                            {group.groupName}
                          </span>
                          <span className="shrink-0 text-[10px] text-neutral-400">
                            {formatRelativeTime(timestamp)}
                          </span>
                        </div>

                        <div className="mt-0.5 flex items-center justify-between gap-1">
                          <span className="truncate text-[11px] text-neutral-500">
                            {isJoiningThis
                              ? '正在重连...'
                              : isCurrent
                                ? connectionState.status === 'connected'
                                  ? `已连接 · ${peers.length + 1} 人在线`
                                  : connectionState.status === 'reconnecting'
                                    ? '信令重连中...'
                                    : '正在连接 Nostr...'
                                : group.lastMessagePreview || '已保存口令 · 点击一键重连'}
                          </span>
                        </div>
                      </div>
                    </button>

                    {/* 悬浮快捷操作：离开当前小组 或 移除历史记录 */}
                    <div className="absolute top-1/2 right-2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                      {isCurrent ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            onLeaveRoom()
                          }}
                          className="rounded-md bg-white/95 p-1 text-neutral-500 shadow-xs hover:text-rose-600"
                          title="退出当前小组"
                        >
                          <LogOut className="h-3.5 w-3.5" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            onRemoveRecentGroup(group.roomId)
                          }}
                          className="rounded-md bg-white/95 p-1 text-neutral-400 shadow-xs hover:text-rose-600"
                          title="从最近小组中移除"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>

      {/* 下半部分：当前小组在线成员与 ECDSA 验签状态 */}
      <div className="flex h-[44%] min-h-48 shrink-0 flex-col border-t border-neutral-200/90 bg-[#f3f3f3]">
        <div className="flex shrink-0 items-center justify-between px-3.5 py-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-neutral-600">
            <Users className="h-3.5 w-3.5 text-neutral-500" />
            <span>在线成员</span>
            <span className="rounded-full bg-neutral-200/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-neutral-700">
              {isInRoom ? peers.length + 1 : 0}
            </span>
          </div>

          {isInRoom && (
            <span
              className="inline-flex items-center gap-1 text-[10px] font-medium text-[#07c160]"
              title="所有成员均在建立连接时完成 ECDSA P-256 签名身份互验"
            >
              <ShieldCheck className="h-3 w-3" />
              ECDSA 验签
            </span>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2.5">
          {!isInRoom ? (
            <div className="flex h-full flex-col items-center justify-center px-4 text-center text-neutral-400">
              <p className="text-xs">未加入小组</p>
              <p className="mt-1 text-[11px]">加入小组后将在此展示在线成员与验签状态</p>
            </div>
          ) : (
            <ul className="space-y-1">
              {/* 本地用户 */}
              {identity && (
                <li className="flex items-center gap-2.5 rounded-lg bg-white/85 px-2.5 py-2 shadow-2xs ring-1 ring-emerald-200/70">
                  <div className="relative shrink-0">
                    <div
                      className="flex h-8 w-8 items-center justify-center rounded-md text-xs font-semibold text-white"
                      style={{ backgroundColor: identity.avatarColor }}
                    >
                      {getAvatarLabel(identity.nickname)}
                    </div>
                    <span className="absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-[#07c160]" />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-neutral-900">
                        {identity.nickname}
                      </span>
                      <span className="shrink-0 rounded bg-[#07c160]/12 px-1.5 py-0.5 text-[10px] font-medium text-[#059c4d]">
                        我
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] text-neutral-400">
                      <span className="truncate">指纹 {identity.id.slice(0, 8)}</span>
                      <span>·</span>
                      <span className="text-[#059c4d]">本地签发</span>
                    </div>
                  </div>
                </li>
              )}

              {/* 已通过 ECDSA 验签的群友 */}
              {filteredPeers.map((peer) => {
                const metric = telemetry.peers[peer.peerId]
                return (
                  <li
                    key={peer.peerId}
                    className="flex items-center gap-2.5 rounded-lg bg-white/75 px-2.5 py-2 transition-colors hover:bg-white"
                  >
                    <div className="relative shrink-0">
                      <div
                        className="flex h-8 w-8 items-center justify-center rounded-md text-xs font-semibold text-white"
                        style={{ backgroundColor: peer.avatarColor }}
                      >
                        {getAvatarLabel(peer.nickname)}
                      </div>
                      <span className="absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-[#07c160]" />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-xs font-medium text-neutral-900">
                          {peer.nickname}
                        </span>
                        <span
                          className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700"
                          title={`ECDSA 公钥指纹已验签: ${peer.id}`}
                        >
                          <ShieldCheck className="h-2.5 w-2.5" />
                          已验签
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-1 font-mono text-[10px] text-neutral-400">
                        <span className="truncate">指纹 {peer.id.slice(0, 8)}</span>
                        {metric && (
                          <span
                            className={`shrink-0 ${
                              metric.transportType === 'relay'
                                ? 'text-amber-600'
                                : 'text-emerald-600'
                            }`}
                          >
                            {metric.rttMs !== null ? `${metric.rttMs}ms ` : ''}
                            {metric.transportType === 'relay'
                              ? '中继'
                              : metric.transportType === 'direct'
                                ? '直连'
                                : 'P2P'}
                          </span>
                        )}
                      </div>
                    </div>
                  </li>
                )
              })}

              {/* 正在握手/验签中的节点 */}
              {unverifiedPeerCount > 0 && (
                <li className="flex items-center gap-2 rounded-lg border border-dashed border-amber-300 bg-amber-50/80 px-2.5 py-2 text-[11px] text-amber-700">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-600" />
                  <span>正在校验 {unverifiedPeerCount} 个节点的 ECDSA 签名...</span>
                </li>
              )}

              {peers.length === 0 && unverifiedPeerCount === 0 && (
                <li className="px-3 py-4 text-center text-[11px] leading-relaxed text-neutral-400">
                  暂无其他群友在线，将当前小组名与密码告知伙伴，或新开标签页输入相同信息即可建立 P2P 直连。
                </li>
              )}
            </ul>
          )}
        </div>
      </div>
    </aside>
  )
}
