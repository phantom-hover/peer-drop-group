import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileText,
  FileVideo,
  Folder,
  FolderOpen,
  HardDrive,
  Loader2,
  X,
  XCircle,
} from 'lucide-react'
import {
  BLOB_FALLBACK_WARNING_BYTES,
  formatByteSize,
  formatEta,
  formatSpeedMBps,
  isFileSystemAccessSupported,
  type FileTransferTask,
  type FolderDownloadBatch,
  type TransferStatus,
} from '../services/fileTransfer.ts'
import type { ChatMessage, ShareTreeManifest, SharedTreeNode } from '../types/protocol.ts'

export interface ShareMessageCardProps {
  message: ChatMessage
  manifest: ShareTreeManifest | undefined
  isSelf: boolean
  isOwnerOnline: boolean
  tasks: FileTransferTask[]
  batches: FolderDownloadBatch[]
  onDownloadFile: (shareId: string, fileId: string) => void
  onDownloadFolder: (shareId: string, directoryNodeId?: string) => void
  onCancelTransfer: (transferId: string) => void
  onCancelBatch: (batchId: string) => void
}

function renderFileTypeIcon(fileName: string, className: string) {
  const ext = fileName.includes('.') ? fileName.split('.').pop()?.toLowerCase() ?? '' : ''
  if (['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'xz', 'bz2', 'iso', 'dmg'].includes(ext)) {
    return <FileArchive className={className} />
  }
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico'].includes(ext)) {
    return <FileImage className={className} />
  }
  if (['mp4', 'mkv', 'mov', 'avi', 'webm', 'flv', 'm4v'].includes(ext)) {
    return <FileVideo className={className} />
  }
  if (['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'].includes(ext)) {
    return <FileAudio className={className} />
  }
  if (
    [
      'ts',
      'tsx',
      'js',
      'jsx',
      'py',
      'go',
      'rs',
      'java',
      'c',
      'cpp',
      'h',
      'cs',
      'json',
      'yaml',
      'yml',
      'toml',
      'html',
      'css',
      'sh',
      'sql',
    ].includes(ext)
  ) {
    return <FileCode2 className={className} />
  }
  if (['md', 'txt', 'pdf', 'doc', 'docx', 'csv', 'log'].includes(ext)) {
    return <FileText className={className} />
  }
  return <FileIcon className={className} />
}

function getTransferStatusMeta(status: TransferStatus): {
  label: string
  badgeClass: string
  barClass: string
} {
  switch (status) {
    case 'waiting':
      return {
        label: '等待中',
        badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
        barClass: 'bg-amber-500',
      }
    case 'transferring':
      return {
        label: '传输中',
        badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
        barClass: 'bg-[#07c160]',
      }
    case 'completed':
      return {
        label: '已完成',
        badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
        barClass: 'bg-[#07c160]',
      }
    case 'cancelled':
      return {
        label: '已取消',
        badgeClass: 'bg-neutral-100 text-neutral-600 border-neutral-200',
        barClass: 'bg-neutral-400',
      }
    case 'error':
      return {
        label: '失败',
        badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
        barClass: 'bg-rose-500',
      }
  }
}

function getStorageModeLabel(mode: FileTransferTask['storageMode']): string {
  switch (mode) {
    case 'fs-stream':
      return '磁盘流式直写'
    case 'blob-fallback':
      return 'Blob 降级'
    case 'sender-disk':
      return '直传上传'
  }
}

function isTransferActive(status: TransferStatus): boolean {
  return status === 'waiting' || status === 'transferring'
}

function TaskProgressRow({
  task,
  compact = false,
  onCancel,
}: {
  task: FileTransferTask
  compact?: boolean
  onCancel: (transferId: string) => void
}) {
  const meta = getTransferStatusMeta(task.status)
  const active = isTransferActive(task.status)
  const directionLabel =
    task.direction === 'upload' ? `发送给 ${task.peerName}` : `接收自 ${task.peerName}`

  return (
    <div
      className={`rounded-lg border border-neutral-200/80 bg-neutral-50/90 ${
        compact ? 'mt-1.5 px-2.5 py-1.5' : 'mt-2.5 px-3 py-2'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${meta.badgeClass}`}
          >
            {active && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
            {task.status === 'completed' && <CheckCircle2 className="h-2.5 w-2.5" />}
            {task.status === 'error' && <XCircle className="h-2.5 w-2.5" />}
            {meta.label}
          </span>
          <span className="truncate text-neutral-600">{directionLabel}</span>
          <span className="hidden rounded bg-neutral-200/70 px-1.5 py-0.5 text-[10px] text-neutral-600 sm:inline">
            {getStorageModeLabel(task.storageMode)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] text-neutral-700">
          <span className="font-semibold text-[#059c4d]">{task.progress.toFixed(1)}%</span>
          {active && (
            <span className="font-semibold text-neutral-900">
              {formatSpeedMBps(task.speedMBps)}
            </span>
          )}
          {active && (
            <button
              type="button"
              onClick={() => onCancel(task.transferId)}
              className="inline-flex items-center gap-0.5 rounded border border-rose-200 bg-white px-1.5 py-0.5 font-sans text-[10px] font-medium text-rose-600 hover:bg-rose-50"
              title="取消此传输任务"
            >
              <X className="h-3 w-3" />
              取消
            </button>
          )}
        </div>
      </div>

      {/* 实时进度条 */}
      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-neutral-200">
        <div
          className={`h-full rounded-full transition-all duration-150 ${meta.barClass}`}
          style={{ width: `${Math.min(100, Math.max(0, task.progress))}%` }}
        />
      </div>

      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[10px] text-neutral-500">
        <span className="font-mono">
          {formatByteSize(task.transferredBytes)} / {formatByteSize(task.totalBytes)}
        </span>
        {active && (
          <span>
            {formatSpeedMBps(task.speedMBps)} · 预计剩余 {formatEta(task.etaSeconds)}
          </span>
        )}
        {task.status === 'error' && task.error && (
          <span className="text-rose-600">{task.error}</span>
        )}
      </div>
    </div>
  )
}

interface TreeNodeRowProps {
  node: SharedTreeNode
  depth: number
  shareId: string
  isSelf: boolean
  isOwnerOnline: boolean
  tasksByFileId: Map<string, FileTransferTask[]>
  onDownloadFile: (shareId: string, fileId: string) => void
  onDownloadFolder: (shareId: string, directoryNodeId?: string) => void
  onCancelTransfer: (transferId: string) => void
}

function TreeNodeRow({
  node,
  depth,
  shareId,
  isSelf,
  isOwnerOnline,
  tasksByFileId,
  onDownloadFile,
  onDownloadFolder,
  onCancelTransfer,
}: TreeNodeRowProps) {
  const [open, setOpen] = useState(depth < 1)

  if (node.type === 'directory') {
    const childCount = node.children?.length ?? 0
    return (
      <div>
        <div
          className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-neutral-100/80"
          style={{ paddingLeft: `${depth * 14 + 8}px` }}
        >
          <button
            type="button"
            onClick={() => setOpen((prev) => !prev)}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          >
            {open ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
            )}
            {open ? (
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500" />
            ) : (
              <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" />
            )}
            <span className="truncate text-xs font-medium text-neutral-800">{node.name}</span>
            <span className="shrink-0 font-mono text-[10px] text-neutral-400">
              ({childCount} 项 · {formatByteSize(node.size)})
            </span>
          </button>

          {!isSelf && (
            <button
              type="button"
              disabled={!isOwnerOnline}
              onClick={() => onDownloadFolder(shareId, node.id)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-neutral-200 bg-white px-2 py-0.5 text-[11px] font-medium text-neutral-700 hover:border-[#07c160]/40 hover:text-[#059c4d] disabled:cursor-not-allowed disabled:opacity-45"
              title={isOwnerOnline ? '批量下载此子目录' : '分享方不在线'}
            >
              <Download className="h-3 w-3" />
              下载目录
            </button>
          )}
        </div>

        {open && node.children && node.children.length > 0 && (
          <div className="space-y-0.5">
            {node.children.map((child) => (
              <TreeNodeRow
                key={child.id}
                node={child}
                depth={depth + 1}
                shareId={shareId}
                isSelf={isSelf}
                isOwnerOnline={isOwnerOnline}
                tasksByFileId={tasksByFileId}
                onDownloadFile={onDownloadFile}
                onDownloadFolder={onDownloadFolder}
                onCancelTransfer={onCancelTransfer}
              />
            ))}
          </div>
        )}
      </div>
    )
  }

  const fileTasks = tasksByFileId.get(node.id) ?? []
  const activeDownload = fileTasks.find(
    (t) => t.direction === 'download' && isTransferActive(t.status),
  )
  const latestDownload = fileTasks.find((t) => t.direction === 'download')
  const visibleTasks = isSelf
    ? fileTasks.filter((t) => t.direction === 'upload').slice(0, 2)
    : latestDownload
      ? [latestDownload]
      : []

  return (
    <div
      className="rounded-lg px-2 py-1.5 transition-colors hover:bg-white/90"
      style={{ paddingLeft: `${depth * 14 + 12}px` }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {renderFileTypeIcon(node.name, 'h-3.5 w-3.5 shrink-0 text-[#07c160]')}
          <span className="truncate text-xs text-neutral-800" title={node.relativePath}>
            {node.name}
          </span>
          <span className="shrink-0 font-mono text-[10px] text-neutral-400">
            {formatByteSize(node.size)}
          </span>
        </div>

        {!isSelf && (
          <div className="shrink-0">
            {activeDownload ? (
              <button
                type="button"
                onClick={() => onCancelTransfer(activeDownload.transferId)}
                className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700 hover:bg-rose-100"
              >
                <X className="h-3 w-3" />
                取消
              </button>
            ) : (
              <button
                type="button"
                disabled={!isOwnerOnline}
                onClick={() => onDownloadFile(shareId, node.id)}
                className="inline-flex items-center gap-1 rounded-md bg-[#07c160] px-2 py-0.5 text-[11px] font-medium text-white hover:bg-[#06ad56] disabled:cursor-not-allowed disabled:opacity-45"
                title={isOwnerOnline ? '按需 P2P 直传下载此文件' : '分享方不在线'}
              >
                <Download className="h-3 w-3" />
                {latestDownload?.status === 'completed' ? '重新下载' : '下载'}
              </button>
            )}
          </div>
        )}
      </div>

      {visibleTasks.map((task) => (
        <TaskProgressRow
          key={task.transferId}
          task={task}
          compact
          onCancel={onCancelTransfer}
        />
      ))}
    </div>
  )
}

export function ShareMessageCard({
  message,
  manifest,
  isSelf,
  isOwnerOnline,
  tasks,
  batches,
  onDownloadFile,
  onDownloadFolder,
  onCancelTransfer,
  onCancelBatch,
}: ShareMessageCardProps) {
  const isDirectory = manifest?.root.type === 'directory'
  const [treeExpanded, setTreeExpanded] = useState(
    () => (manifest?.totalFiles ?? 0) <= 10,
  )

  const fsSupported = useMemo(() => isFileSystemAccessSupported(), [])

  const shareTasks = useMemo(
    () => (manifest ? tasks.filter((t) => t.shareId === manifest.shareId) : []),
    [manifest, tasks],
  )

  const shareBatches = useMemo(
    () => (manifest ? batches.filter((b) => b.shareId === manifest.shareId) : []),
    [manifest, batches],
  )

  const tasksByFileId = useMemo(() => {
    const map = new Map<string, FileTransferTask[]>()
    for (const task of shareTasks) {
      const list = map.get(task.fileId) ?? []
      list.push(task)
      map.set(task.fileId, list)
    }
    return map
  }, [shareTasks])

  // 历史记录中找不到活跃清单（分享方离线或页面已刷新）
  if (!manifest) {
    return (
      <div className="w-full max-w-md rounded-xl border border-neutral-200/90 bg-white px-3.5 py-3 text-left text-neutral-700 shadow-2xs">
        <div className="flex items-start gap-2.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-neutral-100 text-neutral-400">
            <Folder className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium break-words text-neutral-800">{message.content}</p>
            <p className="mt-1 text-[11px] text-neutral-400">
              直传会话暂不可用（分享方已离线或刷新页面），待对方重新上线同步后可拉取。
            </p>
          </div>
        </div>
      </div>
    )
  }

  const singleFileNode = manifest.root.type === 'file' ? manifest.root : null
  const singleFileTasks = singleFileNode ? (tasksByFileId.get(singleFileNode.id) ?? []) : []
  const activeSingleDownload = singleFileTasks.find(
    (t) => t.direction === 'download' && isTransferActive(t.status),
  )
  const latestSingleDownload = singleFileTasks.find((t) => t.direction === 'download')
  const visibleSingleTasks = isSelf
    ? singleFileTasks.filter((t) => t.direction === 'upload').slice(0, 3)
    : latestSingleDownload
      ? [latestSingleDownload]
      : []

  const activeRootBatch = shareBatches.find(
    (b) => b.rootNodeId === manifest.root.id && isTransferActive(b.status),
  )
  const latestBatch = shareBatches[0]

  const showBlobMemoryWarning =
    !isSelf && !fsSupported && manifest.totalBytes >= BLOB_FALLBACK_WARNING_BYTES

  return (
    <div className="w-full min-w-[280px] max-w-[460px] rounded-xl border border-neutral-200/90 bg-white p-3.5 text-left text-neutral-900 shadow-2xs">
      {/* 头部：图标、名称、大小与主操作按钮 */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <div
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border ${
              isDirectory
                ? 'border-amber-200/80 bg-amber-50 text-amber-600'
                : 'border-emerald-200/80 bg-emerald-50 text-[#07c160]'
            }`}
          >
            {isDirectory ? (
              <Folder className="h-5 w-5" />
            ) : (
              renderFileTypeIcon(manifest.rootName, 'h-5 w-5')
            )}
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className="truncate text-[13px] font-semibold text-neutral-900"
                title={manifest.rootName}
              >
                {manifest.rootName}
              </span>
              {isSelf ? (
                <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                  我分享的
                </span>
              ) : isOwnerOnline ? (
                <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                  P2P 在线
                </span>
              ) : (
                <span className="rounded border border-neutral-200 bg-neutral-100 px-1.5 py-0.5 text-[10px] font-medium text-neutral-500">
                  分享方离线
                </span>
              )}
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-neutral-500">
              <span className="font-mono font-medium text-neutral-700">
                {formatByteSize(manifest.totalBytes)}
              </span>
              <span>·</span>
              <span>{isDirectory ? `${manifest.totalFiles} 个文件` : '单文件直传'}</span>
              {!isSelf && (
                <>
                  <span>·</span>
                  <span className="inline-flex items-center gap-0.5 text-neutral-500">
                    <HardDrive className="h-3 w-3" />
                    {fsSupported ? '流式落盘' : 'Blob 降级'}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* 右上角主下载/取消按钮 */}
        <div className="flex shrink-0 items-center gap-1.5">
          {!isSelf &&
            singleFileNode &&
            (activeSingleDownload ? (
              <button
                type="button"
                onClick={() => onCancelTransfer(activeSingleDownload.transferId)}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100"
              >
                <X className="h-3.5 w-3.5" />
                取消
              </button>
            ) : (
              <button
                type="button"
                disabled={!isOwnerOnline}
                onClick={() => onDownloadFile(manifest.shareId, singleFileNode.id)}
                className="inline-flex items-center gap-1 rounded-lg bg-[#07c160] px-3 py-1.5 text-xs font-medium text-white shadow-2xs hover:bg-[#06ad56] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Download className="h-3.5 w-3.5" />
                {latestSingleDownload?.status === 'completed' ? '重新下载' : '下载'}
              </button>
            ))}

          {!isSelf &&
            isDirectory &&
            (activeRootBatch ? (
              <button
                type="button"
                onClick={() => onCancelBatch(activeRootBatch.batchId)}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100"
              >
                <X className="h-3.5 w-3.5" />
                取消全部
              </button>
            ) : (
              <button
                type="button"
                disabled={!isOwnerOnline}
                onClick={() => onDownloadFolder(manifest.shareId)}
                className="inline-flex items-center gap-1 rounded-lg bg-[#07c160] px-3 py-1.5 text-xs font-medium text-white shadow-2xs hover:bg-[#06ad56] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Download className="h-3.5 w-3.5" />
                批量下载
              </button>
            ))}
        </div>
      </div>

      {/* 非 Chromium 大文件内存风险提示 */}
      {showBlobMemoryWarning && (
        <div className="mt-2.5 flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span>
            当前浏览器不支持 File System Access API，将自动降级为 Blob 内存缓存；超过 512MB
            的文件建议使用 Chrome / Edge 流式直写硬盘。
          </span>
        </div>
      )}

      {/* 文件夹批量下载总进度条 */}
      {isDirectory && latestBatch && (
        <div className="mt-2.5 rounded-lg border border-neutral-200/80 bg-neutral-50 px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1.5">
              <span
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${getTransferStatusMeta(latestBatch.status).badgeClass}`}
              >
                {isTransferActive(latestBatch.status) && (
                  <Loader2 className="h-2.5 w-2.5 animate-spin" />
                )}
                {getTransferStatusMeta(latestBatch.status).label}
              </span>
              <span className="font-medium text-neutral-700">
                批量下载：{latestBatch.completedFiles}/{latestBatch.totalFiles} 个文件
              </span>
            </div>

            <div className="flex items-center gap-2 font-mono text-[11px]">
              <span className="font-semibold text-[#059c4d]">
                {latestBatch.progress.toFixed(1)}%
              </span>
              {isTransferActive(latestBatch.status) && (
                <span className="font-semibold text-neutral-900">
                  {formatSpeedMBps(latestBatch.speedMBps)}
                </span>
              )}
              {isTransferActive(latestBatch.status) && (
                <button
                  type="button"
                  onClick={() => onCancelBatch(latestBatch.batchId)}
                  className="inline-flex items-center gap-0.5 rounded border border-rose-200 bg-white px-1.5 py-0.5 font-sans text-[10px] font-medium text-rose-600 hover:bg-rose-50"
                >
                  <X className="h-3 w-3" />
                  取消
                </button>
              )}
            </div>
          </div>

          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-neutral-200">
            <div
              className={`h-full rounded-full transition-all duration-150 ${getTransferStatusMeta(latestBatch.status).barClass}`}
              style={{ width: `${Math.min(100, Math.max(0, latestBatch.progress))}%` }}
            />
          </div>

          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[10px] text-neutral-500">
            <span className="font-mono">
              {formatByteSize(latestBatch.transferredBytes)} /{' '}
              {formatByteSize(latestBatch.totalBytes)}
            </span>
            {latestBatch.currentFileName && isTransferActive(latestBatch.status) && (
              <span className="max-w-48 truncate">正在接收：{latestBatch.currentFileName}</span>
            )}
            {latestBatch.status === 'error' && latestBatch.error && (
              <span className="text-rose-600">{latestBatch.error}</span>
            )}
          </div>
        </div>
      )}

      {/* 单文件传输进度与速率展示 */}
      {singleFileNode &&
        visibleSingleTasks.map((task) => (
          <TaskProgressRow key={task.transferId} task={task} onCancel={onCancelTransfer} />
        ))}

      {/* 文件夹可折叠/展开树形目录 */}
      {isDirectory && (
        <div className="mt-2.5 border-t border-neutral-100 pt-2">
          <button
            type="button"
            onClick={() => setTreeExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1 text-xs font-medium text-neutral-600 transition-colors hover:text-neutral-900"
          >
            {treeExpanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            {treeExpanded
              ? `折叠目录树（${manifest.totalFiles} 个文件）`
              : `展开目录树（${manifest.totalFiles} 个文件）`}
          </button>

          {treeExpanded && manifest.root.children && (
            <div className="mt-2 max-h-72 space-y-0.5 overflow-y-auto rounded-xl border border-neutral-200/70 bg-neutral-50/70 p-1.5">
              {manifest.root.children.map((child) => (
                <TreeNodeRow
                  key={child.id}
                  node={child}
                  depth={0}
                  shareId={manifest.shareId}
                  isSelf={isSelf}
                  isOwnerOnline={isOwnerOnline}
                  tasksByFileId={tasksByFileId}
                  onDownloadFile={onDownloadFile}
                  onDownloadFolder={onDownloadFolder}
                  onCancelTransfer={onCancelTransfer}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
