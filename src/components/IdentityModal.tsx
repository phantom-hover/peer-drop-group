import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react'
import { AVATAR_COLOR_PALETTE, exportIdentity } from '../services/identity.ts'
import type { LocalIdentity } from '../types/protocol.ts'
import { getAvatarLabel } from '../utils/format.ts'

export interface IdentityModalProps {
  open: boolean
  identity: LocalIdentity | null
  onClose: () => void
  onUpdateProfile: (updates: { nickname?: string; avatarColor?: string }) => Promise<void>
  onImportIdentity: (rawJson: string) => Promise<void>
  onRegenerateIdentity: () => Promise<void>
  onNotify: (kind: 'success' | 'error', text: string) => void
}

function IdentityModalContent({
  identity,
  onClose,
  onUpdateProfile,
  onImportIdentity,
  onRegenerateIdentity,
  onNotify,
}: Omit<IdentityModalProps, 'open'>) {
  const [nickname, setNickname] = useState(() => identity?.nickname ?? '')
  const [savingProfile, setSavingProfile] = useState(false)
  const [activeTab, setActiveTab] = useState<'export' | 'import'>('export')
  const [importText, setImportText] = useState('')
  const [importing, setImporting] = useState(false)
  const [confirmRegenerate, setConfirmRegenerate] = useState(false)
  const [regenerating, setRegenerating] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const exportedJson = useMemo(() => {
    if (!identity) return ''
    try {
      return exportIdentity(identity)
    } catch {
      return ''
    }
  }, [identity])

  async function handleCopy(tag: string, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(tag)
      setTimeout(() => {
        setCopiedKey((prev) => (prev === tag ? null : prev))
      }, 1800)
    } catch {
      onNotify('error', '复制失败，请手动选中文本复制')
    }
  }

  async function handleSaveNickname(e: FormEvent) {
    e.preventDefault()
    if (!identity || savingProfile) return
    setSavingProfile(true)
    try {
      await onUpdateProfile({ nickname })
    } finally {
      setSavingProfile(false)
    }
  }

  function handleDownloadJson() {
    if (!identity || !exportedJson) return
    const blob = new Blob([exportedJson], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `peerdrop-identity-${identity.id.slice(0, 8)}.json`
    link.click()
    URL.revokeObjectURL(url)
    onNotify('success', '身份密钥 JSON 备份已开始下载，请妥善保管私钥文件')
  }

  async function handleLoadImportFile(file: File | undefined) {
    if (!file) return
    try {
      const content = await file.text()
      setImportText(content)
      setActiveTab('import')
      onNotify('success', `已载入密钥文件「${file.name}」，点击“验证并导入”生效`)
    } catch {
      onNotify('error', '读取密钥 JSON 文件失败')
    }
  }

  async function handleConfirmImport() {
    if (!importText.trim() || importing) return
    setImporting(true)
    try {
      await onImportIdentity(importText)
      setImportText('')
      onClose()
    } finally {
      setImporting(false)
    }
  }

  async function handleRegenerate() {
    if (regenerating) return
    setRegenerating(true)
    try {
      await onRegenerateIdentity()
      setConfirmRegenerate(false)
    } finally {
      setRegenerating(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-black/10"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="flex shrink-0 items-center justify-between border-b border-neutral-100 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#07c160]/12 text-[#07c160]">
              <KeyRound className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-neutral-900">身份与 ECDSA 密钥管理</h2>
              <p className="text-[11px] text-neutral-500">
                Web Crypto ECDSA P-256 本地非对称密钥，跨设备导入导出无需账号密码
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600"
            aria-label="关闭弹窗"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
          {!identity ? (
            <p className="py-6 text-center text-xs text-neutral-500">正在初始化本地身份...</p>
          ) : (
            <>
              {/* 身份名片 + 昵称头像编辑 */}
              <section className="rounded-xl border border-neutral-200/90 bg-neutral-50/70 p-4">
                <div className="flex items-center gap-3.5">
                  <div className="relative shrink-0">
                    <div
                      className="flex h-12 w-12 items-center justify-center rounded-xl text-base font-semibold text-white shadow-xs"
                      style={{ backgroundColor: identity.avatarColor }}
                    >
                      {getAvatarLabel(identity.nickname)}
                    </div>
                    <span className="absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full border-2 border-white bg-[#07c160]" />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-semibold text-neutral-900">
                        {identity.nickname}
                      </span>
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700 ring-1 ring-emerald-200">
                        <ShieldCheck className="h-3 w-3" />
                        P-256 已就绪
                      </span>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-neutral-500">
                      <span className="font-mono text-[11px] text-neutral-700">
                        指纹: {identity.id}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopy('fingerprint', identity.id)}
                        className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-neutral-500 hover:bg-neutral-200/70 hover:text-neutral-900"
                      >
                        {copiedKey === 'fingerprint' ? (
                          <>
                            <Check className="h-3 w-3 text-[#07c160]" />
                            已复制
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            复制
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                {/* 昵称修改 */}
                <form onSubmit={(e) => void handleSaveNickname(e)} className="mt-3.5 flex gap-2">
                  <input
                    type="text"
                    value={nickname}
                    onChange={(e) => setNickname(e.target.value)}
                    maxLength={32}
                    placeholder="设置显示昵称"
                    className="min-w-0 flex-1 rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs text-neutral-900 outline-none focus:border-[#07c160]"
                  />
                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="rounded-lg bg-neutral-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
                  >
                    {savingProfile ? '保存中...' : '保存昵称'}
                  </button>
                </form>

                {/* 头像色块选择 */}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-neutral-500">头像色块：</span>
                  {AVATAR_COLOR_PALETTE.map((color) => (
                    <button
                      key={color}
                      type="button"
                      onClick={() => void onUpdateProfile({ avatarColor: color })}
                      className={`h-5 w-5 rounded-md transition-transform ${
                        identity.avatarColor === color
                          ? 'scale-110 ring-2 ring-neutral-900 ring-offset-1'
                          : 'opacity-80 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: color }}
                      title={`切换头像色 ${color}`}
                    />
                  ))}
                </div>
              </section>

              {/* 导入 / 导出 JSON 切换 */}
              <section>
                <div className="flex items-center gap-1 rounded-xl bg-neutral-100 p-1 text-xs">
                  <button
                    type="button"
                    onClick={() => setActiveTab('export')}
                    className={`flex-1 rounded-lg py-1.5 font-medium transition-colors ${
                      activeTab === 'export'
                        ? 'bg-white text-neutral-900 shadow-xs'
                        : 'text-neutral-500 hover:text-neutral-800'
                    }`}
                  >
                    导出密钥（JSON 备份）
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('import')}
                    className={`flex-1 rounded-lg py-1.5 font-medium transition-colors ${
                      activeTab === 'import'
                        ? 'bg-white text-neutral-900 shadow-xs'
                        : 'text-neutral-500 hover:text-neutral-800'
                    }`}
                  >
                    导入密钥（恢复身份）
                  </button>
                </div>

                {activeTab === 'export' ? (
                  <div className="mt-3 space-y-3">
                    <div className="flex items-start gap-2 rounded-lg border border-amber-200/80 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-800">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                      <span>
                        导出的 JSON 包含您的 ECDSA 私钥（<code className="font-mono">d</code>{' '}
                        字段），请勿分享给他人；仅用于个人跨设备迁移身份。
                      </span>
                    </div>

                    <textarea
                      readOnly
                      rows={7}
                      value={exportedJson}
                      className="w-full rounded-xl border border-neutral-200 bg-neutral-50 p-3 font-mono text-[11px] leading-relaxed text-neutral-700 outline-none"
                    />

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void handleCopy('exportJson', exportedJson)}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-neutral-200 bg-white px-3 py-2 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
                      >
                        {copiedKey === 'exportJson' ? (
                          <Check className="h-3.5 w-3.5 text-[#07c160]" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copiedKey === 'exportJson' ? '已复制完整 JSON' : '复制 JSON 文本'}
                      </button>

                      <button
                        type="button"
                        onClick={handleDownloadJson}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#07c160] px-3 py-2 text-xs font-medium text-white hover:bg-[#06ad56]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        下载 .json 备份文件
                      </button>
                    </div>

                    {/* 重置生成新身份（二次确认） */}
                    <div className="border-t border-neutral-100 pt-3">
                      {!confirmRegenerate ? (
                        <button
                          type="button"
                          onClick={() => setConfirmRegenerate(true)}
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50/70 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100/70"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          重新生成全新密钥身份（将覆盖当前本地私钥）
                        </button>
                      ) : (
                        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3">
                          <p className="text-xs font-medium text-rose-800">
                            确定要覆盖当前私钥并生成全新身份吗？未备份的原私钥将无法找回。
                          </p>
                          <div className="mt-2.5 flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setConfirmRegenerate(false)}
                              className="rounded-lg border border-neutral-200 bg-white px-3 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={regenerating}
                              onClick={() => void handleRegenerate()}
                              className="rounded-lg bg-rose-600 px-3 py-1 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                            >
                              {regenerating ? '生成中...' : '确认覆盖生成'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 space-y-3">
                    <p className="text-xs text-neutral-500">
                      粘贴之前导出的 JSON 密钥包，或从本地选择 <code className="font-mono">.json</code>{' '}
                      备份文件。导入前将自动验证公私钥匹配与指纹完整性。
                    </p>

                    <textarea
                      rows={7}
                      value={importText}
                      onChange={(e) => setImportText(e.target.value)}
                      placeholder='{"version": 1, "identity": { ... }}'
                      className="w-full rounded-xl border border-neutral-200 bg-white p-3 font-mono text-[11px] leading-relaxed text-neutral-800 outline-none focus:border-[#07c160]"
                    />

                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      onChange={(e) => {
                        void handleLoadImportFile(e.target.files?.[0])
                        e.target.value = ''
                      }}
                    />

                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-neutral-200 bg-white px-3.5 py-2 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
                      >
                        <Upload className="h-3.5 w-3.5" />
                        选择 JSON 文件
                      </button>

                      <button
                        type="button"
                        disabled={importing || !importText.trim()}
                        onClick={() => void handleConfirmImport()}
                        className="flex-1 rounded-xl bg-[#07c160] px-4 py-2 text-xs font-semibold text-white hover:bg-[#06ad56] disabled:opacity-50"
                      >
                        {importing ? '正在校验公私钥...' : '验证并导入身份'}
                      </button>
                    </div>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export function IdentityModal({ open, identity, ...props }: IdentityModalProps) {
  if (!open) return null
  return <IdentityModalContent key={identity?.id ?? 'loading'} identity={identity} {...props} />
}
