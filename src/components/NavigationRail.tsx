import {
  ArrowUpDown,
  KeyRound,
  MessageSquare,
  Settings,
  ShieldCheck,
  Wifi,
  WifiOff,
} from 'lucide-react'
import type { LocalIdentity, RoomConnectionState } from '../types/protocol.ts'
import { getAvatarLabel } from '../utils/format.ts'

export interface NavigationRailProps {
  identity: LocalIdentity | null
  identityLoading: boolean
  connectionState: RoomConnectionState
  onlineMemberCount: number
  activeTransferCount: number
  hasCustomNetworkConfig: boolean
  sidebarVisibleOnMobile: boolean
  activeModal: 'identity' | 'network' | 'join' | null
  transferDrawerOpen: boolean
  onSelectGroupsView: () => void
  onOpenIdentityModal: () => void
  onOpenNetworkModal: () => void
  onToggleTransferDrawer: () => void
}

function getConnectionDotColor(status: RoomConnectionState['status']): string {
  switch (status) {
    case 'connected':
      return 'bg-[#07c160]'
    case 'connecting':
    case 'reconnecting':
      return 'bg-amber-400 animate-pulse'
    case 'error':
      return 'bg-rose-500'
    default:
      return 'bg-neutral-500'
  }
}

function getConnectionTooltip(state: RoomConnectionState): string {
  switch (state.status) {
    case 'connected':
      return `Nostr 信令已连接 (${state.connectedRelays}/${state.totalRelays} Relays)`
    case 'connecting':
      return '正在连接公共 Nostr Relays...'
    case 'reconnecting':
      return '信令重连中...'
    case 'error':
      return state.lastError || '连接异常'
    default:
      return '未加入小组'
  }
}

export function NavigationRail({
  identity,
  identityLoading,
  connectionState,
  onlineMemberCount,
  activeTransferCount,
  hasCustomNetworkConfig,
  sidebarVisibleOnMobile,
  activeModal,
  transferDrawerOpen,
  onSelectGroupsView,
  onOpenIdentityModal,
  onOpenNetworkModal,
  onToggleTransferDrawer,
}: NavigationRailProps) {
  const isGroupsActive = activeModal === null && !transferDrawerOpen

  return (
    <nav
      aria-label="主导航栏"
      className="flex w-[68px] shrink-0 flex-col items-center justify-between bg-[#2b2d30] py-3.5 text-neutral-300 select-none"
    >
      {/* 顶部：当前用户头像色块、昵称与公钥指纹状态灯 */}
      <div className="flex w-full flex-col items-center gap-5">
        <button
          type="button"
          onClick={onOpenIdentityModal}
          className="group flex w-full flex-col items-center gap-1.5 px-1.5 focus:outline-none"
          title={
            identity
              ? `${identity.nickname}\nECDSA P-256 指纹: ${identity.id}\n点击管理身份与密钥`
              : '正在加载本地 ECDSA 身份...'
          }
        >
          <div className="relative">
            <div
              className="flex h-10 w-10 items-center justify-center rounded-lg text-sm font-semibold text-white shadow-sm ring-1 ring-white/15 transition-transform group-hover:scale-105"
              style={{ backgroundColor: identity?.avatarColor ?? '#404040' }}
            >
              {identity ? getAvatarLabel(identity.nickname) : '…'}
            </div>
            {/* 公钥指纹状态灯 */}
            <span
              className={`absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full border-2 border-[#2b2d30] ${
                identity && !identityLoading
                  ? 'bg-[#07c160]'
                  : 'bg-amber-400 animate-pulse'
              }`}
              title={identity ? `ECDSA 公钥指纹已就绪 (${identity.id})` : '正在初始化密钥'}
            />
          </div>

          <span className="w-full truncate text-center text-[11px] font-medium text-neutral-200 group-hover:text-white">
            {identity ? identity.nickname : '加载中'}
          </span>

          <span className="inline-flex items-center gap-1 rounded bg-white/8 px-1.5 py-0.5 font-mono text-[9px] text-neutral-400 group-hover:bg-white/12 group-hover:text-neutral-200">
            <ShieldCheck className="h-2.5 w-2.5 shrink-0 text-[#07c160]" />
            {identity ? identity.id.slice(0, 6) : '------'}
          </span>
        </button>

        {/* 中部核心导航入口 */}
        <div className="flex w-full flex-col items-center gap-2 px-2">
          <button
            type="button"
            onClick={onSelectGroupsView}
            className={`relative flex h-11 w-11 flex-col items-center justify-center rounded-xl transition-colors ${
              isGroupsActive
                ? 'bg-[#07c160]/18 text-[#07c160]'
                : 'text-neutral-400 hover:bg-white/8 hover:text-neutral-100'
            }`}
            title={sidebarVisibleOnMobile ? '群组列表' : '切换群组列表'}
            aria-label="群组列表"
          >
            <MessageSquare className="h-5 w-5" />
            <span className="mt-0.5 text-[9px] leading-none font-medium">群组</span>
            {onlineMemberCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#07c160] px-1 text-[9px] font-semibold text-white">
                {onlineMemberCount > 99 ? '99+' : onlineMemberCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onOpenIdentityModal}
            className={`relative flex h-11 w-11 flex-col items-center justify-center rounded-xl transition-colors ${
              activeModal === 'identity'
                ? 'bg-[#07c160]/18 text-[#07c160]'
                : 'text-neutral-400 hover:bg-white/8 hover:text-neutral-100'
            }`}
            title="身份密钥管理（修改资料 / 导入导出 JSON）"
            aria-label="身份密钥管理"
          >
            <KeyRound className="h-5 w-5" />
            <span className="mt-0.5 text-[9px] leading-none font-medium">密钥</span>
          </button>

          <button
            type="button"
            onClick={onOpenNetworkModal}
            className={`relative flex h-11 w-11 flex-col items-center justify-center rounded-xl transition-colors ${
              activeModal === 'network'
                ? 'bg-[#07c160]/18 text-[#07c160]'
                : 'text-neutral-400 hover:bg-white/8 hover:text-neutral-100'
            }`}
            title="网络与存储设置（自定义 STUN/TURN、Nostr Relay 与缓存管理）"
            aria-label="网络与存储设置"
          >
            <Settings className="h-5 w-5" />
            <span className="mt-0.5 text-[9px] leading-none font-medium">设置</span>
            {hasCustomNetworkConfig && (
              <span
                className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-sky-400"
                title="已启用自定义网络节点"
              />
            )}
          </button>
        </div>
      </div>

      {/* 底部：传输队列快捷按钮与网络状态指示灯 */}
      <div className="flex w-full flex-col items-center gap-3 px-2">
        <button
          type="button"
          onClick={onToggleTransferDrawer}
          className={`relative flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
            transferDrawerOpen
              ? 'bg-[#07c160]/20 text-[#07c160]'
              : activeTransferCount > 0
                ? 'bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25'
                : 'text-neutral-400 hover:bg-white/8 hover:text-neutral-200'
          }`}
          title={
            activeTransferCount > 0
              ? `传输任务队列（${activeTransferCount} 个进行中）`
              : '查看文件传输队列'
          }
          aria-label="文件传输队列"
        >
          <ArrowUpDown className="h-4.5 w-4.5" />
          {activeTransferCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-bold text-neutral-950">
              {activeTransferCount}
            </span>
          )}
        </button>

        <div
          className="flex flex-col items-center gap-1 rounded-lg px-2 py-1 text-neutral-400"
          title={getConnectionTooltip(connectionState)}
        >
          <div className="relative flex items-center justify-center">
            {connectionState.status === 'connected' ? (
              <Wifi className="h-4 w-4 text-[#07c160]" />
            ) : (
              <WifiOff className="h-4 w-4 text-neutral-500" />
            )}
            <span
              className={`absolute -right-1 -bottom-0.5 h-2 w-2 rounded-full ${getConnectionDotColor(connectionState.status)}`}
            />
          </div>
          <span className="font-mono text-[9px] text-neutral-500">
            {connectionState.totalRelays > 0
              ? `${connectionState.connectedRelays}/${connectionState.totalRelays}`
              : 'P2P'}
          </span>
        </div>
      </div>
    </nav>
  )
}
