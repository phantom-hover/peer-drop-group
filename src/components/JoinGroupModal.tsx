import { useEffect, useState, type FormEvent } from 'react'
import { Dices, Eye, EyeOff, Lock, LogIn, ShieldCheck, Users, X } from 'lucide-react'
import { generateRoomPassword } from '../utils/format.ts'

export interface JoinGroupModalProps {
  open: boolean
  joining: boolean
  initialGroupName?: string
  initialPassword?: string
  onClose: () => void
  onSubmit: (params: { groupName: string; password: string; remember: boolean }) => Promise<void>
}

function JoinGroupModalContent({
  joining,
  initialGroupName = '',
  initialPassword = '',
  onClose,
  onSubmit,
}: Omit<JoinGroupModalProps, 'open'>) {
  const [groupName, setGroupName] = useState(initialGroupName)
  const [password, setPassword] = useState(initialPassword)
  const [showPassword, setShowPassword] = useState(false)
  const [remember, setRemember] = useState(true)
  const [errorText, setErrorText] = useState<string | null>(null)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !joining) {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [joining, onClose])

  async function handleFormSubmit(e: FormEvent) {
    e.preventDefault()
    const trimmedName = groupName.trim()
    if (!trimmedName) {
      setErrorText('请输入小组名称')
      return
    }
    if (!password.trim()) {
      setErrorText('请输入小组密码')
      return
    }
    setErrorText(null)
    try {
      await onSubmit({ groupName: trimmedName, password, remember })
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!joining) onClose()
      }}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-black/10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-neutral-100 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#07c160]/12 text-[#07c160]">
              <Users className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-neutral-900">新建 / 加入加密小组</h2>
              <p className="text-[11px] text-neutral-500">
                任意相同的小组名与密码将自动汇合到同一 P2P 房间
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={joining}
            onClick={onClose}
            className="rounded-lg p-1.5 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600 disabled:opacity-40"
            aria-label="关闭弹窗"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleFormSubmit(e)} className="space-y-4 p-5">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-neutral-700">小组名称</label>
            <input
              type="text"
              autoFocus
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="例如：design-sync 或 家庭共享相册"
              maxLength={64}
              className="w-full rounded-xl border border-neutral-200 px-3.5 py-2.5 text-sm text-neutral-900 outline-none transition-colors focus:border-[#07c160] focus:ring-2 focus:ring-[#07c160]/15"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label className="text-xs font-medium text-neutral-700">小组访问密码</label>
              <button
                type="button"
                onClick={() => {
                  setPassword(generateRoomPassword(12))
                  setShowPassword(true)
                }}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#07c160] hover:underline"
              >
                <Dices className="h-3 w-3" />
                生成随机口令
              </button>
            </div>
            <div className="relative">
              <Lock className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-neutral-400" />
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入房间口令（与好友约定一致）"
                className="w-full rounded-xl border border-neutral-200 py-2.5 pr-10 pl-9 text-sm text-neutral-900 outline-none transition-colors focus:border-[#07c160] focus:ring-2 focus:ring-[#07c160]/15"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute top-1/2 right-3 -translate-y-1/2 text-neutral-400 hover:text-neutral-700"
                title={showPassword ? '隐藏密码' : '显示密码'}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-neutral-200/80 bg-neutral-50/70 px-3 py-2.5">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 rounded accent-[#07c160]"
            />
            <span className="text-xs leading-relaxed text-neutral-600">
              保存至本机「最近小组」，下次点击一键重连，无需重新输入密码
            </span>
          </label>

          <div className="flex items-start gap-2 rounded-xl bg-emerald-50/70 px-3 py-2.5 text-[11px] leading-relaxed text-emerald-800">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#07c160]" />
            <span>
              小组名与密码仅在本地经 <code className="font-mono font-semibold">SHA-256</code>{' '}
              派生房间哈希和信令加密密钥，公共 Nostr Relay 不会看到明文小组名与通信内容。
            </span>
          </div>

          {errorText && (
            <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {errorText}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={joining}
              onClick={onClose}
              className="rounded-xl border border-neutral-200 px-4 py-2 text-xs font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={joining}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#07c160] px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#06ad56] disabled:opacity-50"
            >
              <LogIn className="h-3.5 w-3.5" />
              {joining ? '正在连接...' : '进入小组'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export function JoinGroupModal({ open, ...props }: JoinGroupModalProps) {
  if (!open) return null
  return <JoinGroupModalContent {...props} />
}
