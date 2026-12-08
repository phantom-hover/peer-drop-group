import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Folder,
  Loader2,
  X,
  XCircle,
} from 'lucide-react'
import {
  formatByteSize,
  formatEta,
  formatSpeedMBps,
  type FileTransferTask,
  type FolderDownloadBatch,
  type TransferStatus,
} from '../services/fileTransfer.ts'

export interface TransferDrawerProps {
  open: boolean
  tasks: FileTransferTask[]
  batches: FolderDownloadBatch[]
  onClose: () => void
  onCancelTransfer: (transferId: string) => void
  onCancelBatch: (batchId: string) => void
}

function isActive(status: TransferStatus): boolean {
  return status === 'waiting' || status === 'transferring'
}

export function TransferDrawer({
  open,
  tasks,
  batches,
  onClose,
  onCancelTransfer,
  onCancelBatch,
}: TransferDrawerProps) {
  if (!open) return null

  const activeCount = tasks.filter((t) => isActive(t.status)).length

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/25 backdrop-blur-[1px]" onClick={onClose}>
      <aside
        className="flex h-full w-full max-w-sm flex-col border-l border-neutral-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-neutral-100 px-4 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900">实时传输任务</h2>
            <p className="text-[11px] text-neutral-500">
              {activeCount > 0 ? `${activeCount} 个任务进行中` : `共 ${tasks.length} 条传输记录`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700"
            aria-label="关闭传输抽屉"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          {batches.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
                文件夹批量任务 ({batches.length})
              </h3>
              {batches.map((batch) => {
                const running = isActive(batch.status)
                return (
                  <div
                    key={batch.batchId}
                    className="rounded-xl border border-neutral-200 bg-neutral-50/70 p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Folder className="h-4 w-4 shrink-0 text-amber-500" />
                        <span className="truncate text-xs font-semibold text-neutral-800">
                          {batch.folderName}
                        </span>
                      </div>
                      {running && (
                        <button
                          type="button"
                          onClick={() => onCancelBatch(batch.batchId)}
                          className="shrink-0 rounded border border-rose-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-rose-600 hover:bg-rose-50"
                        >
                          取消
                        </button>
                      )}
                    </div>

                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-neutral-200">
                      <div
                        className="h-full rounded-full bg-[#07c160] transition-all duration-150"
                        style={{ width: `${Math.min(100, Math.max(0, batch.progress))}%` }}
                      />
                    </div>

                    <div className="mt-1.5 flex items-center justify-between font-mono text-[10.5px] text-neutral-500">
                      <span>
                        {batch.completedFiles}/{batch.totalFiles} 文件 · {batch.progress.toFixed(1)}%
                      </span>
                      {running && (
                        <span className="font-semibold text-neutral-800">
                          {formatSpeedMBps(batch.speedMBps)}
                        </span>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {tasks.length === 0 ? (
            <div className="py-12 text-center text-xs text-neutral-400">
              <p>暂无文件传输任务</p>
              <p className="mt-1 text-[11px]">
                拖拽或选择文件/文件夹共享后，所有实时上传与下载任务将在此汇总展示。
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <h3 className="text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
                单文件传输 ({tasks.length})
              </h3>
              {tasks.map((task) => {
                const running = isActive(task.status)
                return (
                  <div
                    key={task.transferId}
                    className="rounded-xl border border-neutral-200 bg-white p-3 shadow-2xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {task.direction === 'upload' ? (
                          <ArrowUpRight className="h-4 w-4 shrink-0 text-sky-600" />
                        ) : (
                          <ArrowDownLeft className="h-4 w-4 shrink-0 text-[#07c160]" />
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-neutral-900">
                            {task.fileName}
                          </div>
                          <div className="text-[10.5px] text-neutral-400">
                            {task.direction === 'upload'
                              ? `发送给 ${task.peerName}`
                              : `下载自 ${task.peerName}`}
                          </div>
                        </div>
                      </div>

                      {running ? (
                        <button
                          type="button"
                          onClick={() => onCancelTransfer(task.transferId)}
                          className="shrink-0 rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-medium text-rose-700 hover:bg-rose-100"
                        >
                          取消
                        </button>
                      ) : task.status === 'completed' ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-[#07c160]" />
                      ) : task.status === 'error' ? (
                        <XCircle className="h-4 w-4 shrink-0 text-rose-500" />
                      ) : (
                        <span className="text-[10px] text-neutral-400">已取消</span>
                      )}
                    </div>

                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-neutral-100">
                      <div
                        className={`h-full rounded-full transition-all duration-150 ${
                          task.status === 'error'
                            ? 'bg-rose-500'
                            : task.status === 'cancelled'
                              ? 'bg-neutral-400'
                              : 'bg-[#07c160]'
                        }`}
                        style={{ width: `${Math.min(100, Math.max(0, task.progress))}%` }}
                      />
                    </div>

                    <div className="mt-1.5 flex items-center justify-between font-mono text-[10.5px] text-neutral-500">
                      <span>
                        {formatByteSize(task.transferredBytes)} / {formatByteSize(task.totalBytes)}
                      </span>
                      {running ? (
                        <span className="inline-flex items-center gap-1 font-semibold text-neutral-800">
                          <Loader2 className="h-2.5 w-2.5 animate-spin text-[#07c160]" />
                          {formatSpeedMBps(task.speedMBps)} · {formatEta(task.etaSeconds)}
                        </span>
                      ) : (
                        <span>{task.progress.toFixed(0)}%</span>
                      )}
                    </div>

                    {task.status === 'error' && task.error && (
                      <p className="mt-1 text-[10.5px] text-rose-600">{task.error}</p>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </aside>
    </div>
  )
}
