import {
  BUFFERED_HIGH_WATER_MARK,
  BUFFERED_LOW_WATER_MARK,
  FILE_CHUNK_SIZE,
  type FileAckSignal,
  type FileChunkMeta,
  type ReqFileSignal,
  type ShareTreeManifest,
  type SharedTreeNode,
} from '../types/protocol.ts'
import { p2pRoom, type P2PRoomService, type Unsubscribe } from './p2pRoom.ts'

// ---------------------------------------------------------------------------
// 常量配置
// ---------------------------------------------------------------------------

/** 专用大文件直传 WebRTC DataChannel 标识（预协商模式，不触发 Trystero ondatachannel） */
const FILE_DATA_CHANNEL_LABEL = 'peerdrop-file-stream' as const
const FILE_DATA_CHANNEL_ID = 10 as const

/** 二进制分片帧头魔数与版本："PDF\x01" */
const FRAME_MAGIC_0 = 0x50 // 'P'
const FRAME_MAGIC_1 = 0x44 // 'D'
const FRAME_MAGIC_2 = 0x46 // 'F'
const FRAME_VERSION = 0x01
const FRAME_FIXED_HEADER_BYTES = 24
const FRAME_FLAG_EOF = 0x01
const MAX_ID_UTF8_BYTES = 128

const MIN_CHUNK_SIZE = 4 * 1024
const MAX_CHUNK_SIZE = 32 * 1024

/** 接收端每落盘 512KB 回传一次滑动窗口 FILE_ACK */
const ACK_STEP_BYTES = 512 * 1024
/** 端到端滑动窗口上限 4MB（防止慢速硬盘场景下接收端内存堆积） */
const ACK_WINDOW_BYTES = 4 * 1024 * 1024

const CHANNEL_OPEN_TIMEOUT_MS = 15_000
const COMPLETION_ACK_TIMEOUT_MS = 30_000
const BUFFER_POLL_FALLBACK_MS = 120
const PROGRESS_EMIT_INTERVAL_MS = 120
const SPEED_WINDOW_MS = 1500
const SPEED_DECAY_TICK_MS = 500
const BLOB_REVOKE_DELAY_MS = 60_000
const MAX_TREE_DEPTH = 64

/** Blob 降级模式大文件内存风险提示阈值（512MB） */
export const BLOB_FALLBACK_WARNING_BYTES = 512 * 1024 * 1024

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

// ---------------------------------------------------------------------------
// File System Access API & Drag-and-Drop 轻量类型定义（无外部全局依赖）
// ---------------------------------------------------------------------------

interface FileSystemWritableFileStreamLike {
  write(data: BufferSource | Blob | string): Promise<void>
  close(): Promise<void>
  abort(reason?: unknown): Promise<void>
}

interface FileSystemFileHandleLike {
  readonly kind: 'file'
  readonly name: string
  createWritable(): Promise<FileSystemWritableFileStreamLike>
}

interface FileSystemDirectoryHandleLike {
  readonly kind: 'directory'
  readonly name: string
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FileSystemDirectoryHandleLike>
  getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FileSystemFileHandleLike>
}

interface SaveFilePickerOptionsLike {
  suggestedName?: string
  excludeAcceptAllOption?: boolean
}

interface DirectoryPickerOptionsLike {
  mode?: 'read' | 'readwrite'
}

interface WindowWithFileSystemAccess extends Window {
  showSaveFilePicker?: (
    options?: SaveFilePickerOptionsLike,
  ) => Promise<FileSystemFileHandleLike>
  showDirectoryPicker?: (
    options?: DirectoryPickerOptionsLike,
  ) => Promise<FileSystemDirectoryHandleLike>
}

interface WebkitFileSystemEntryLike {
  readonly isFile: boolean
  readonly isDirectory: boolean
  readonly name: string
  readonly fullPath: string
}

interface WebkitFileSystemFileEntryLike extends WebkitFileSystemEntryLike {
  readonly isFile: true
  file(
    successCallback: (file: File) => void,
    errorCallback?: (error: DOMException) => void,
  ): void
}

interface WebkitFileSystemDirectoryReaderLike {
  readEntries(
    successCallback: (entries: WebkitFileSystemEntryLike[]) => void,
    errorCallback?: (error: DOMException) => void,
  ): void
}

interface WebkitFileSystemDirectoryEntryLike extends WebkitFileSystemEntryLike {
  readonly isDirectory: true
  createReader(): WebkitFileSystemDirectoryReaderLike
}

// ---------------------------------------------------------------------------
// 公开类型定义
// ---------------------------------------------------------------------------

export type TransferDirection = 'upload' | 'download'

export type TransferStatus =
  | 'waiting'
  | 'transferring'
  | 'completed'
  | 'cancelled'
  | 'error'

export type TransferStorageMode = 'fs-stream' | 'blob-fallback' | 'sender-disk'

export interface FileWithRelativePath {
  file: File
  relativePath?: string
}

export interface ParsedShareTreeResult {
  manifest: ShareTreeManifest
  fileMap: Map<string, File>
}

export interface FileTransferTask {
  transferId: string
  batchId?: string
  shareId: string
  fileId: string
  fileName: string
  relativePath: string
  direction: TransferDirection
  peerId: string
  peerName: string
  status: TransferStatus
  storageMode: TransferStorageMode
  transferredBytes: number
  totalBytes: number
  /** 0 ~ 100 进度百分比 */
  progress: number
  /** 实时速率（字节/秒） */
  speedBytesPerSec: number
  /** 实时速率（MB/s，按 1024*1024 换算） */
  speedMBps: number
  /** 预计剩余时间（秒），未知为 null */
  etaSeconds: number | null
  startedAt: number
  updatedAt: number
  completedAt?: number
  error?: string
}

export interface FolderDownloadBatch {
  batchId: string
  shareId: string
  rootNodeId: string
  folderName: string
  status: TransferStatus
  storageMode: 'fs-stream' | 'blob-fallback'
  totalFiles: number
  completedFiles: number
  failedFiles: number
  totalBytes: number
  transferredBytes: number
  /** 0 ~ 100 进度百分比 */
  progress: number
  speedBytesPerSec: number
  speedMBps: number
  currentFileName?: string
  error?: string
  startedAt: number
  updatedAt: number
}

type ManifestsListener = (manifests: ShareTreeManifest[]) => void
type TasksListener = (tasks: FileTransferTask[]) => void
type BatchesListener = (batches: FolderDownloadBatch[]) => void

// ---------------------------------------------------------------------------
// 内部运行时上下文类型
// ---------------------------------------------------------------------------

interface SpeedSample {
  time: number
  bytes: number
}

interface DecodedChunkFrame extends FileChunkMeta {
  data: Uint8Array<ArrayBuffer>
}

interface PeerChannelEntry {
  pc: RTCPeerConnection
  channel: RTCDataChannel
}

interface OutgoingTransferContext {
  transferId: string
  shareId: string
  fileId: string
  peerId: string
  controller: AbortController
  totalBytes: number
  ackedOffset: number
  completeReceived: boolean
  ackWaiters: Set<() => void>
  completeWaiters: Set<() => void>
  samples: SpeedSample[]
  lastEmitAt: number
  remoteError: string | null
  remoteCancelled: boolean
}

interface IncomingTransferContext {
  transferId: string
  batchId?: string
  shareId: string
  fileId: string
  fileName: string
  mimeType: string
  peerId: string
  controller: AbortController
  storageMode: 'fs-stream' | 'blob-fallback'
  writable: FileSystemWritableFileStreamLike | null
  blobChunks: Uint8Array<ArrayBuffer>[]
  totalBytes: number
  writtenBytes: number
  expectedSeq: number
  lastAckedOffset: number
  pendingChunks: DecodedChunkFrame[]
  isDraining: boolean
  aborted: boolean
  settled: boolean
  samples: SpeedSample[]
  lastEmitAt: number
  resolveDone: () => void
  rejectDone: (error: Error) => void
  donePromise: Promise<void>
}

interface ActiveBatchContext {
  batch: FolderDownloadBatch
  controller: AbortController
  activeTransferId: string | null
  completedBytesBase: number
  currentFileTransferred: number
}

// ---------------------------------------------------------------------------
// 通用工具函数
// ---------------------------------------------------------------------------

function generateId(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  let hex = ''
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0')
  }
  return hex
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  )
}

function stripControlChars(input: string): string {
  let result = ''
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    if (code > 0x1f && code !== 0x7f) {
      result += input[i]!
    }
  }
  return result
}

function sanitizePathSegment(segment: string): string {
  const cleaned = stripControlChars(segment)
    .replace(/[<>:"/\\|?*]/g, '_')
    .trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return ''
  }
  return cleaned
}

export function sanitizeFileName(name: string): string {
  const safe = sanitizePathSegment(name)
  return safe || 'download.bin'
}

function normalizeRelativeSegments(rawPath: string, fallbackFileName: string): string[] {
  const normalized = rawPath.replace(/\\/g, '/')
  const segments = normalized
    .split('/')
    .map((part) => sanitizePathSegment(part))
    .filter((part) => part.length > 0)

  if (segments.length === 0) {
    return [sanitizeFileName(fallbackFileName)]
  }
  return segments
}

export function isFileSystemAccessSupported(): boolean {
  if (typeof window === 'undefined' || !window.isSecureContext) {
    return false
  }
  const win = window as WindowWithFileSystemAccess
  return typeof win.showSaveFilePicker === 'function'
}

export function isDirectoryPickerSupported(): boolean {
  if (typeof window === 'undefined' || !window.isSecureContext) {
    return false
  }
  const win = window as WindowWithFileSystemAccess
  return typeof win.showDirectoryPicker === 'function'
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'] as const
  let value = bytes / 1024
  let unitIdx = 0
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024
    unitIdx += 1
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${value.toFixed(digits)} ${units[unitIdx]!}`
}

export function formatSpeedMBps(speedMBps: number): string {
  if (!Number.isFinite(speedMBps) || speedMBps <= 0) {
    return '0.00 MB/s'
  }
  if (speedMBps >= 100) {
    return `${speedMBps.toFixed(1)} MB/s`
  }
  return `${speedMBps.toFixed(2)} MB/s`
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return '--'
  }
  const rounded = Math.ceil(seconds)
  if (rounded < 60) return `${rounded}s`
  const mins = Math.floor(rounded / 60)
  const secs = rounded % 60
  if (mins < 60) return `${mins}m ${secs}s`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  return `${hours}h ${remMins}m`
}

export function collectFileNodes(node: SharedTreeNode): SharedTreeNode[] {
  if (node.type === 'file') {
    return [node]
  }
  const files: SharedTreeNode[] = []
  if (node.children) {
    for (const child of node.children) {
      files.push(...collectFileNodes(child))
    }
  }
  return files
}

export function findTreeNodeById(
  root: SharedTreeNode,
  nodeId: string,
): SharedTreeNode | null {
  if (root.id === nodeId) {
    return root
  }
  if (root.type === 'directory' && root.children) {
    for (const child of root.children) {
      const found = findTreeNodeById(child, nodeId)
      if (found) return found
    }
  }
  return null
}

function isActiveStatus(status: TransferStatus): boolean {
  return status === 'waiting' || status === 'transferring'
}

function computeProgress(transferredBytes: number, totalBytes: number, status: TransferStatus): number {
  if (status === 'completed') return 100
  if (totalBytes <= 0) return 0
  return Math.min(100, Math.max(0, (transferredBytes / totalBytes) * 100))
}

function recordSpeedSample(
  samples: SpeedSample[],
  now: number,
  transferredBytes: number,
  startedAt: number,
): number {
  const last = samples[samples.length - 1]
  // 至少间隔 50ms 记录一个采样点，将滑动窗口数组长度严格控制在 <= 32，避免高速传输时 shift() 产生开销
  if (!last || now - last.time >= 50) {
    samples.push({ time: now, bytes: transferredBytes })
  }
  const cutoff = now - SPEED_WINDOW_MS
  while (samples.length > 2 && samples[0]!.time < cutoff) {
    samples.shift()
  }

  const oldest = samples[0]!
  const deltaMs = now - oldest.time
  const deltaBytes = transferredBytes - oldest.bytes
  if (deltaMs >= 150 && deltaBytes >= 0) {
    return (deltaBytes * 1000) / deltaMs
  }

  const totalElapsedMs = now - startedAt
  if (totalElapsedMs >= 100 && transferredBytes > 0) {
    return (transferredBytes * 1000) / totalElapsedMs
  }
  return 0
}

// ---------------------------------------------------------------------------
// 文件夹与文件元数据解析（严格零预读文件内容）
// ---------------------------------------------------------------------------

function readDirectoryEntriesOnce(
  reader: WebkitFileSystemDirectoryReaderLike,
): Promise<WebkitFileSystemEntryLike[]> {
  return new Promise((resolve, reject) => {
    reader.readEntries(resolve, reject)
  })
}

async function readAllDirectoryEntries(
  dirEntry: WebkitFileSystemDirectoryEntryLike,
): Promise<WebkitFileSystemEntryLike[]> {
  const reader = dirEntry.createReader()
  const allEntries: WebkitFileSystemEntryLike[] = []
  while (true) {
    const batch = await readDirectoryEntriesOnce(reader)
    if (batch.length === 0) break
    allEntries.push(...batch)
  }
  return allEntries
}

function readFileFromEntry(fileEntry: WebkitFileSystemFileEntryLike): Promise<File> {
  return new Promise((resolve, reject) => {
    fileEntry.file(resolve, reject)
  })
}

async function traverseWebkitEntry(
  entry: WebkitFileSystemEntryLike,
  parentPrefix: string,
  depth: number,
  output: FileWithRelativePath[],
): Promise<void> {
  if (depth > MAX_TREE_DEPTH) return
  const safeName = sanitizePathSegment(entry.name)
  const relPath = parentPrefix ? `${parentPrefix}/${safeName}` : safeName

  if (entry.isFile) {
    const fileEntry = entry as WebkitFileSystemFileEntryLike
    const file = await readFileFromEntry(fileEntry)
    output.push({
      file,
      relativePath: relPath || file.name,
    })
    return
  }

  if (entry.isDirectory) {
    const dirEntry = entry as WebkitFileSystemDirectoryEntryLike
    const children = await readAllDirectoryEntries(dirEntry)
    for (const child of children) {
      await traverseWebkitEntry(child, relPath, depth + 1, output)
    }
  }
}

/**
 * 从拖拽事件的 DataTransfer 中递归提取文件与相对路径（仅提取 File 句柄，不读取文件内容）
 */
export async function extractFilesFromDataTransfer(
  dataTransfer: DataTransfer,
): Promise<FileWithRelativePath[]> {
  const items = Array.from(dataTransfer.items ?? [])
  // 必须在事件同步阶段提取 Entry，避免 await 后浏览器清空 DataTransfer
  const entries: WebkitFileSystemEntryLike[] = []
  for (const item of items) {
    if (item.kind !== 'file') continue
    const rawEntry =
      typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null
    if (rawEntry) {
      entries.push(rawEntry as unknown as WebkitFileSystemEntryLike)
    }
  }

  if (entries.length > 0) {
    const collected: FileWithRelativePath[] = []
    for (const entry of entries) {
      await traverseWebkitEntry(entry, '', 0, collected)
    }
    return collected
  }

  return Array.from(dataTransfer.files ?? []).map((file) => ({
    file,
    relativePath: file.webkitRelativePath || file.name,
  }))
}

interface MutableDirectoryBuilder {
  id: string
  name: string
  relativePath: string
  dirs: Map<string, MutableDirectoryBuilder>
  files: SharedTreeNode[]
}

function finalizeDirectoryBuilder(builder: MutableDirectoryBuilder): SharedTreeNode {
  const childDirs = Array.from(builder.dirs.values())
    .map((dir) => finalizeDirectoryBuilder(dir))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))

  const childFiles = [...builder.files].sort((a, b) =>
    a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
  )

  const children = [...childDirs, ...childFiles]
  let totalSize = 0
  for (const child of children) {
    totalSize += child.size
  }

  return {
    id: builder.id,
    name: builder.name,
    type: 'directory',
    relativePath: builder.relativePath,
    size: totalSize,
    children,
  }
}

/**
 * 将单个/多个 File 或文件夹解析为轻量的 ShareTreeManifest 与本地 Map<fileId, File> 索引。
 * 严格遵守零预读原则：绝不读取文件内容到内存。
 */
export function buildShareTreeManifest(
  input: FileList | readonly File[] | readonly FileWithRelativePath[],
  owner: {
    ownerId: string
    ownerPeerId: string
    ownerName?: string
  },
): ParsedShareTreeResult {
  const normalizedInputs: Array<{ file: File; segments: string[] }> = []

  const rawArray: ReadonlyArray<File | FileWithRelativePath> = Array.isArray(input)
    ? input
    : Array.from(input as ArrayLike<File | FileWithRelativePath>)

  for (const item of rawArray) {
    const file = item instanceof File ? item : item.file
    const rawRel =
      item instanceof File
        ? file.webkitRelativePath || file.name
        : item.relativePath || file.webkitRelativePath || file.name
    const segments = normalizeRelativeSegments(rawRel, file.name)
    normalizedInputs.push({ file, segments })
  }

  if (normalizedInputs.length === 0) {
    throw new Error('未选择任何有效文件')
  }

  const fileMap = new Map<string, File>()
  const shareId = generateId()
  const createdAt = Date.now()

  // 情况 1：单个独立文件（无父目录路径）
  if (normalizedInputs.length === 1 && normalizedInputs[0]!.segments.length === 1) {
    const { file, segments } = normalizedInputs[0]!
    const fileId = generateId()
    fileMap.set(fileId, file)

    const rootNode: SharedTreeNode = {
      id: fileId,
      name: segments[0]!,
      type: 'file',
      relativePath: segments[0]!,
      size: file.size,
      lastModified: file.lastModified,
      ...(file.type ? { mimeType: file.type } : {}),
    }

    return {
      manifest: {
        shareId,
        ownerId: owner.ownerId,
        ownerPeerId: owner.ownerPeerId,
        ...(owner.ownerName ? { ownerName: owner.ownerName } : {}),
        rootName: rootNode.name,
        totalFiles: 1,
        totalBytes: file.size,
        createdAt,
        root: rootNode,
      },
      fileMap,
    }
  }

  // 检查所有文件是否位于同一个顶级文件夹下（如 webkitdirectory 或拖入单个文件夹）
  const firstRootSegment = normalizedInputs[0]!.segments[0]!
  const sharesSingleRootDir = normalizedInputs.every(
    (item) => item.segments.length >= 2 && item.segments[0] === firstRootSegment,
  )

  const rootName = sharesSingleRootDir
    ? firstRootSegment
    : normalizedInputs.length === 1
      ? normalizedInputs[0]!.segments[normalizedInputs[0]!.segments.length - 1]!
      : `${normalizedInputs[0]!.segments[normalizedInputs[0]!.segments.length - 1]!} 等 ${normalizedInputs.length} 个文件`

  const rootBuilder: MutableDirectoryBuilder = {
    id: generateId(),
    name: rootName,
    relativePath: sharesSingleRootDir ? firstRootSegment : '',
    dirs: new Map(),
    files: [],
  }

  let totalBytes = 0

  for (const { file, segments } of normalizedInputs) {
    const fileId = generateId()
    fileMap.set(fileId, file)
    totalBytes += file.size

    const subSegments = sharesSingleRootDir ? segments.slice(1) : segments
    let cursor = rootBuilder
    const walkedPath: string[] = sharesSingleRootDir ? [firstRootSegment] : []

    for (let i = 0; i < subSegments.length - 1; i += 1) {
      const dirName = subSegments[i]!
      walkedPath.push(dirName)
      let childDir = cursor.dirs.get(dirName)
      if (!childDir) {
        childDir = {
          id: generateId(),
          name: dirName,
          relativePath: walkedPath.join('/'),
          dirs: new Map(),
          files: [],
        }
        cursor.dirs.set(dirName, childDir)
      }
      cursor = childDir
    }

    const fileName = subSegments[subSegments.length - 1]!
    const relativePath = segments.join('/')
    cursor.files.push({
      id: fileId,
      name: fileName,
      type: 'file',
      relativePath,
      size: file.size,
      lastModified: file.lastModified,
      ...(file.type ? { mimeType: file.type } : {}),
    })
  }

  const rootNode = finalizeDirectoryBuilder(rootBuilder)

  return {
    manifest: {
      shareId,
      ownerId: owner.ownerId,
      ownerPeerId: owner.ownerPeerId,
      ...(owner.ownerName ? { ownerName: owner.ownerName } : {}),
      rootName,
      totalFiles: normalizedInputs.length,
      totalBytes,
      createdAt,
      root: rootNode,
    },
    fileMap,
  }
}

// ---------------------------------------------------------------------------
// 远端目录树清单结构校验
// ---------------------------------------------------------------------------

function validateTreeNode(candidate: unknown, depth: number): SharedTreeNode | null {
  if (depth > MAX_TREE_DEPTH || !isRecord(candidate)) return null
  const { id, name, type, relativePath, size, lastModified, mimeType, children } = candidate

  if (
    typeof id !== 'string' ||
    id.trim().length === 0 ||
    typeof name !== 'string' ||
    name.trim().length === 0 ||
    (type !== 'file' && type !== 'directory') ||
    typeof relativePath !== 'string' ||
    typeof size !== 'number' ||
    !Number.isFinite(size) ||
    size < 0
  ) {
    return null
  }

  if (type === 'file') {
    return {
      id,
      name,
      type: 'file',
      relativePath,
      size,
      ...(typeof lastModified === 'number' && Number.isFinite(lastModified)
        ? { lastModified }
        : {}),
      ...(typeof mimeType === 'string' && mimeType.length > 0 ? { mimeType } : {}),
    }
  }

  if (!Array.isArray(children)) return null
  const validChildren: SharedTreeNode[] = []
  for (const child of children) {
    const validated = validateTreeNode(child, depth + 1)
    if (!validated) return null
    validChildren.push(validated)
  }

  return {
    id,
    name,
    type: 'directory',
    relativePath,
    size,
    children: validChildren,
  }
}

function validateShareTreeManifest(
  candidate: unknown,
  fromPeerId: string,
): ShareTreeManifest | null {
  if (!isRecord(candidate)) return null
  const { shareId, ownerId, ownerName, rootName, totalFiles, totalBytes, createdAt, root } =
    candidate

  if (
    typeof shareId !== 'string' ||
    shareId.trim().length === 0 ||
    typeof ownerId !== 'string' ||
    ownerId.trim().length === 0 ||
    typeof rootName !== 'string' ||
    rootName.trim().length === 0 ||
    typeof totalFiles !== 'number' ||
    !Number.isInteger(totalFiles) ||
    totalFiles < 0 ||
    typeof totalBytes !== 'number' ||
    !Number.isFinite(totalBytes) ||
    totalBytes < 0 ||
    typeof createdAt !== 'number' ||
    !Number.isFinite(createdAt) ||
    createdAt <= 0
  ) {
    return null
  }

  const validRoot = validateTreeNode(root, 0)
  if (!validRoot) return null

  return {
    shareId,
    ownerId,
    ownerPeerId: fromPeerId,
    ...(typeof ownerName === 'string' && ownerName.trim().length > 0
      ? { ownerName: ownerName.trim().slice(0, 32) }
      : {}),
    rootName,
    totalFiles,
    totalBytes,
    createdAt,
    root: validRoot,
  }
}

// ---------------------------------------------------------------------------
// 二进制 FILE_CHUNK 帧编解码（支持 Float64 偏移，安全覆盖 20GB ~ 9PB）
// ---------------------------------------------------------------------------

function encodeFileChunkFrame(meta: FileChunkMeta, payload: ArrayBuffer): ArrayBuffer {
  const transferIdBytes = textEncoder.encode(meta.transferId)
  const fileIdBytes = textEncoder.encode(meta.fileId)

  if (
    transferIdBytes.byteLength === 0 ||
    transferIdBytes.byteLength > MAX_ID_UTF8_BYTES ||
    fileIdBytes.byteLength === 0 ||
    fileIdBytes.byteLength > MAX_ID_UTF8_BYTES
  ) {
    throw new Error('分片帧头标识长度超出协议范围')
  }

  const headerBytes =
    FRAME_FIXED_HEADER_BYTES + transferIdBytes.byteLength + fileIdBytes.byteLength
  const frame = new ArrayBuffer(headerBytes + payload.byteLength)
  const view = new DataView(frame)
  const out = new Uint8Array(frame)

  out[0] = FRAME_MAGIC_0
  out[1] = FRAME_MAGIC_1
  out[2] = FRAME_MAGIC_2
  out[3] = FRAME_VERSION
  out[4] = meta.eof ? FRAME_FLAG_EOF : 0
  out[5] = transferIdBytes.byteLength
  out[6] = fileIdBytes.byteLength
  out[7] = 0

  view.setUint32(8, meta.seq, false)
  view.setFloat64(12, meta.offset, false)
  view.setUint32(20, payload.byteLength, false)

  out.set(transferIdBytes, FRAME_FIXED_HEADER_BYTES)
  out.set(fileIdBytes, FRAME_FIXED_HEADER_BYTES + transferIdBytes.byteLength)
  if (payload.byteLength > 0) {
    out.set(new Uint8Array(payload), headerBytes)
  }

  return frame
}

function decodeFileChunkFrame(buffer: ArrayBuffer): DecodedChunkFrame | null {
  if (buffer.byteLength < FRAME_FIXED_HEADER_BYTES) return null

  const bytes = new Uint8Array(buffer)
  if (
    bytes[0] !== FRAME_MAGIC_0 ||
    bytes[1] !== FRAME_MAGIC_1 ||
    bytes[2] !== FRAME_MAGIC_2 ||
    bytes[3] !== FRAME_VERSION
  ) {
    return null
  }

  const flags = bytes[4]!
  const transferIdLen = bytes[5]!
  const fileIdLen = bytes[6]!

  const headerBytes = FRAME_FIXED_HEADER_BYTES + transferIdLen + fileIdLen
  if (transferIdLen === 0 || fileIdLen === 0 || buffer.byteLength < headerBytes) {
    return null
  }

  const view = new DataView(buffer)
  const seq = view.getUint32(8, false)
  const offset = view.getFloat64(12, false)
  const byteLength = view.getUint32(20, false)

  if (
    !Number.isFinite(offset) ||
    offset < 0 ||
    headerBytes + byteLength !== buffer.byteLength
  ) {
    return null
  }

  const transferId = textDecoder.decode(
    bytes.subarray(FRAME_FIXED_HEADER_BYTES, FRAME_FIXED_HEADER_BYTES + transferIdLen),
  )
  const fileId = textDecoder.decode(
    bytes.subarray(FRAME_FIXED_HEADER_BYTES + transferIdLen, headerBytes),
  )

  const payloadBuffer = buffer.slice(headerBytes, headerBytes + byteLength)
  const data = new Uint8Array(payloadBuffer)

  return {
    transferId,
    fileId,
    seq,
    offset,
    byteLength,
    eof: (flags & FRAME_FLAG_EOF) !== 0,
    data,
  }
}

// ---------------------------------------------------------------------------
// WebRTC DataChannel 建链与背压控制工具
// ---------------------------------------------------------------------------

function waitForChannelOpen(
  channel: RTCDataChannel,
  signal: AbortSignal,
  timeoutMs = CHANNEL_OPEN_TIMEOUT_MS,
): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException('传输已取消', 'AbortError'))
  }
  if (channel.readyState === 'open') {
    return Promise.resolve()
  }
  if (channel.readyState === 'closing' || channel.readyState === 'closed') {
    return Promise.reject(new Error('文件直传通道已关闭'))
  }

  return new Promise((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      channel.removeEventListener('open', onOpen)
      channel.removeEventListener('close', onClose)
      channel.removeEventListener('error', onError)
      signal.removeEventListener('abort', onAbort)
    }

    const finish = (err?: Error) => {
      if (settled) return
      settled = true
      cleanup()
      if (err) reject(err)
      else resolve()
    }

    const onOpen = () => finish()
    const onClose = () => finish(new Error('文件直传通道在打开前已关闭'))
    const onError = () => finish(new Error('文件直传通道建立失败'))
    const onAbort = () => finish(new DOMException('传输已取消', 'AbortError'))

    channel.addEventListener('open', onOpen)
    channel.addEventListener('close', onClose)
    channel.addEventListener('error', onError)
    signal.addEventListener('abort', onAbort, { once: true })

    timer = setTimeout(() => {
      finish(new Error('等待 P2P 文件直传通道打开超时'))
    }, timeoutMs)

    if (channel.readyState === 'open') {
      finish()
    } else if (channel.readyState === 'closing' || channel.readyState === 'closed') {
      finish(new Error('文件直传通道已关闭'))
    }
  })
}

/**
 * 监听底层 WebRTC dataChannel.bufferedAmount，积压超过高水位（256KB）时暂停读取，
 * 直到排空至低水位（64KB）后恢复，确保 20GB 大文件发送时浏览器内存恒定可控。
 */
function waitForBufferedAmountLow(
  channel: RTCDataChannel,
  lowWaterMark: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException('传输已取消', 'AbortError'))
  }
  if (channel.readyState !== 'open') {
    return Promise.reject(new Error('文件直传通道已断开'))
  }

  try {
    channel.bufferedAmountLowThreshold = lowWaterMark
  } catch {
    // 某些受限环境可能拒绝修改阈值，后续通过兜底定时器依然可安全恢复
  }

  if (channel.bufferedAmount <= lowWaterMark) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    let settled = false
    let pollTimer: ReturnType<typeof setInterval> | null = null

    const cleanup = () => {
      if (pollTimer !== null) {
        clearInterval(pollTimer)
        pollTimer = null
      }
      channel.removeEventListener('bufferedamountlow', onLow)
      channel.removeEventListener('close', onClose)
      channel.removeEventListener('error', onError)
      signal.removeEventListener('abort', onAbort)
    }

    const finish = (err?: Error) => {
      if (settled) return
      settled = true
      cleanup()
      if (err) reject(err)
      else resolve()
    }

    const onLow = () => {
      if (channel.bufferedAmount <= lowWaterMark) {
        finish()
      }
    }
    const onClose = () => finish(new Error('发送背压等待期间通道已关闭'))
    const onError = () => finish(new Error('发送背压等待期间通道异常'))
    const onAbort = () => finish(new DOMException('传输已取消', 'AbortError'))

    channel.addEventListener('bufferedamountlow', onLow)
    channel.addEventListener('close', onClose)
    channel.addEventListener('error', onError)
    signal.addEventListener('abort', onAbort, { once: true })

    // 兜底检查：避免个别浏览器在注册监听瞬间跨过阈值导致未触发 bufferedamountlow
    pollTimer = setInterval(() => {
      if (signal.aborted) {
        finish(new DOMException('传输已取消', 'AbortError'))
        return
      }
      if (channel.readyState !== 'open') {
        finish(new Error('文件直传通道已断开'))
        return
      }
      if (channel.bufferedAmount <= lowWaterMark) {
        finish()
      }
    }, BUFFER_POLL_FALLBACK_MS)

    if (channel.bufferedAmount <= lowWaterMark) {
      finish()
    }
  })
}

function triggerBlobDownload(
  chunks: Uint8Array<ArrayBuffer>[],
  fileName: string,
  mimeType: string,
): void {
  const blob = new Blob(chunks, { type: mimeType || 'application/octet-stream' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = sanitizeFileName(fileName)
  link.rel = 'noopener'
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => {
    URL.revokeObjectURL(url)
  }, BLOB_REVOKE_DELAY_MS)
}

async function createNestedFileWritable(
  rootDirHandle: FileSystemDirectoryHandleLike,
  relativeSegments: string[],
): Promise<FileSystemWritableFileStreamLike> {
  if (relativeSegments.length === 0) {
    throw new Error('无效的文件相对路径')
  }

  let currentDir = rootDirHandle
  for (let i = 0; i < relativeSegments.length - 1; i += 1) {
    const dirName = sanitizePathSegment(relativeSegments[i]!)
    if (!dirName) continue
    currentDir = await currentDir.getDirectoryHandle(dirName, { create: true })
  }

  const leafName = sanitizeFileName(relativeSegments[relativeSegments.length - 1]!)
  const fileHandle = await currentDir.getFileHandle(leafName, { create: true })
  return fileHandle.createWritable()
}

// ---------------------------------------------------------------------------
// 核心 P2P 20GB 级文件与文件夹流式直传服务
// ---------------------------------------------------------------------------

export class FileTransferService {
  private readonly roomService: P2PRoomService
  private roomSubscriptions: Unsubscribe[] = []
  private currentRoomId: string | null = null

  /** 本地待分享文件句柄索引（仅保存 File 引用，不预读内容） */
  private localFiles = new Map<string, File>()
  /** 本机发布的 shareId -> fileId 集合 */
  private localShareFileIds = new Map<string, Set<string>>()
  /** 房间内全部已知的共享清单（本机 + 远端） */
  private manifests = new Map<string, ShareTreeManifest>()

  /** peerId -> 专用大文件直传 RTCDataChannel */
  private peerChannels = new Map<string, PeerChannelEntry>()

  /** 传输任务快照表（包含活跃与已完成/已取消任务） */
  private tasks = new Map<string, FileTransferTask>()
  /** 活跃上传上下文（transferId -> context） */
  private outgoingTransfers = new Map<string, OutgoingTransferContext>()
  /** 活跃下载上下文（transferId -> context） */
  private incomingTransfers = new Map<string, IncomingTransferContext>()
  /** 文件夹批量下载任务（batchId -> context） */
  private folderBatches = new Map<string, ActiveBatchContext>()

  private manifestsListeners = new Set<ManifestsListener>()
  private tasksListeners = new Set<TasksListener>()
  private batchesListeners = new Set<BatchesListener>()

  private speedDecayTimer: ReturnType<typeof setInterval> | null = null

  constructor(roomService: P2PRoomService) {
    this.roomService = roomService
    this.currentRoomId = roomService.getConnectionState().roomId
    this.bindRoomEvents()
  }

  // -------------------------------------------------------------------------
  // 房间事件绑定与生命周期清理
  // -------------------------------------------------------------------------

  private bindRoomEvents(): void {
    this.roomSubscriptions = [
      this.roomService.onConnectionStateChange((state) => {
        if (state.roomId !== this.currentRoomId) {
          this.currentRoomId = state.roomId
          this.resetRoomSession()
        }
      }),
      this.roomService.onPeerJoin((peerId) => {
        this.handlePeerJoined(peerId)
      }),
      this.roomService.onPeerLeave((peerId) => {
        this.handlePeerLeft(peerId)
      }),
      this.roomService.onShareTree((manifest, fromPeerId) => {
        this.handleIncomingShareTree(manifest, fromPeerId)
      }),
      this.roomService.onReqFile((signal, fromPeerId) => {
        this.handleIncomingReqFile(signal, fromPeerId)
      }),
      this.roomService.onFileAck((signal, fromPeerId) => {
        this.handleIncomingFileAck(signal, fromPeerId)
      }),
    ]
  }

  /**
   * 销毁服务实例（移除全部房间事件监听并终止活跃传输）
   */
  dispose(): void {
    this.resetRoomSession()
    for (const unsub of this.roomSubscriptions) {
      unsub()
    }
    this.roomSubscriptions = []
    this.manifestsListeners.clear()
    this.tasksListeners.clear()
    this.batchesListeners.clear()
  }

  private resetRoomSession(): void {
    this.stopSpeedDecayTimer()

    // 1. 中止全部活跃批量任务
    for (const batchCtx of this.folderBatches.values()) {
      batchCtx.controller.abort()
    }
    this.folderBatches.clear()

    // 2. 中止全部上传任务
    for (const outCtx of this.outgoingTransfers.values()) {
      outCtx.controller.abort()
      this.wakeOutgoingWaiters(outCtx)
    }
    this.outgoingTransfers.clear()

    // 3. 中止全部下载任务并释放写入流 / Blob 缓存
    for (const inCtx of this.incomingTransfers.values()) {
      this.abortIncomingContext(inCtx, '已离开房间，传输终止', false)
    }
    this.incomingTransfers.clear()

    // 4. 关闭并清理所有专用大文件 DataChannel
    for (const entry of this.peerChannels.values()) {
      this.detachChannel(entry.channel)
      try {
        entry.channel.close()
      } catch {
        // ignore close error
      }
    }
    this.peerChannels.clear()

    // 5. 清空房间级目录树与本地句柄索引
    this.localFiles.clear()
    this.localShareFileIds.clear()
    this.manifests.clear()
    this.tasks.clear()

    this.emitManifestsChanged()
    this.emitTasksChanged()
    this.emitBatchesChanged()
  }

  private handlePeerJoined(peerId: string): void {
    // 1. 预先建立与新节点的专用大文件 DataChannel，降低首次拉取延迟
    try {
      this.getOrCreateDataChannel(peerId)
    } catch {
      // 延迟至首次传输时按需创建
    }

    // 2. 自动向新加入成员补发本机当前房间内仍有效的共享目录树清单
    if (this.localShareFileIds.size === 0) return

    const selfMember = this.roomService.getSelfMember()
    for (const shareId of this.localShareFileIds.keys()) {
      const existing = this.manifests.get(shareId)
      if (!existing) continue
      const updatedManifest: ShareTreeManifest = {
        ...existing,
        ...(selfMember?.peerId ? { ownerPeerId: selfMember.peerId } : {}),
        ...(selfMember?.nickname ? { ownerName: selfMember.nickname } : {}),
      }
      this.manifests.set(shareId, updatedManifest)
      void this.roomService.broadcastShareTree(updatedManifest, peerId).catch((err) => {
        console.warn(`[fileTransfer] 向新成员 ${peerId} 同步共享目录失败:`, err)
      })
    }
  }

  private handlePeerLeft(peerId: string): void {
    const channelEntry = this.peerChannels.get(peerId)
    if (channelEntry) {
      this.peerChannels.delete(peerId)
      this.detachChannel(channelEntry.channel)
      try {
        channelEntry.channel.close()
      } catch {
        // ignore
      }
    }

    // 终止发往该断线节点的上传任务
    for (const outCtx of Array.from(this.outgoingTransfers.values())) {
      if (outCtx.peerId !== peerId) continue
      outCtx.remoteError = '接收方连接已断开'
      outCtx.controller.abort()
      this.wakeOutgoingWaiters(outCtx)
    }

    // 终止来自该断线节点的下载任务
    for (const inCtx of Array.from(this.incomingTransfers.values())) {
      if (inCtx.peerId !== peerId) continue
      this.abortIncomingContext(inCtx, '分享方连接已断开', false)
    }
  }

  // -------------------------------------------------------------------------
  // 1. 分享文件与文件夹（仅广播元数据，绝不预读文件内容）
  // -------------------------------------------------------------------------

  /**
   * 分享单个/多个文件或整个文件夹到当前群组：
   * - 零内存预读，仅构建轻量目录树并保存本地 File 句柄引用
   * - 通过 p2pRoom 广播 SHARE_TREE 元数据并发送带签名的 share 群聊卡片消息
   */
  async shareFiles(
    input: FileList | readonly File[] | readonly FileWithRelativePath[],
  ): Promise<ShareTreeManifest> {
    const connState = this.roomService.getConnectionState()
    const selfMember = this.roomService.getSelfMember()
    if (!connState.roomId || !selfMember) {
      throw new Error('请先加入小组房间后再分享文件或文件夹')
    }

    const { manifest, fileMap } = buildShareTreeManifest(input, {
      ownerId: selfMember.id,
      ownerPeerId: selfMember.peerId,
      ownerName: selfMember.nickname,
    })

    const fileIdSet = new Set<string>()
    for (const [fileId, file] of fileMap.entries()) {
      this.localFiles.set(fileId, file)
      fileIdSet.add(fileId)
    }
    this.localShareFileIds.set(manifest.shareId, fileIdSet)
    this.manifests.set(manifest.shareId, manifest)
    this.emitManifestsChanged()

    // 1. 向群内在线成员广播目录树元数据清单
    try {
      await this.roomService.broadcastShareTree(manifest)
    } catch (err) {
      console.warn('[fileTransfer] 广播 SHARE_TREE 时部分节点发送失败:', err)
    }

    // 2. 发送带 ECDSA 签名的群聊共享卡片消息，确保时间线与历史记录一致展示
    const isFolder = manifest.root.type === 'directory'
    const summaryText = isFolder
      ? `分享了文件夹「${manifest.rootName}」（共 ${manifest.totalFiles} 个文件，${formatByteSize(manifest.totalBytes)}）`
      : `分享了文件「${manifest.rootName}」（${formatByteSize(manifest.totalBytes)}）`

    await this.roomService.sendChatMessage(summaryText, {
      kind: 'share',
      shareTreeId: manifest.shareId,
    })

    return manifest
  }

  private handleIncomingShareTree(rawManifest: ShareTreeManifest, fromPeerId: string): void {
    const validated = validateShareTreeManifest(rawManifest, fromPeerId)
    if (!validated) {
      console.warn(`[fileTransfer] 忽略无效的 SHARE_TREE 清单，来源 peerId=${fromPeerId}`)
      return
    }

    // 若已存在同 shareId 的本地分享清单，不让远端覆盖本地归属
    if (this.localShareFileIds.has(validated.shareId)) {
      return
    }

    const peerInfo = this.roomService.getPeerByPeerId(fromPeerId)
    const enriched: ShareTreeManifest = {
      ...validated,
      ownerPeerId: fromPeerId,
      ownerName: peerInfo?.nickname ?? validated.ownerName,
    }

    this.manifests.set(enriched.shareId, enriched)
    this.emitManifestsChanged()
  }

  // -------------------------------------------------------------------------
  // 2. 专用 WebRTC DataChannel 管理（negotiated: true, id: 10）
  // -------------------------------------------------------------------------

  private getOrCreateDataChannel(peerId: string): RTCDataChannel {
    const pc = this.roomService.getPeerConnection(peerId)
    if (!pc) {
      throw new Error('目标成员当前未建立 WebRTC 直连，无法传输文件')
    }

    const existing = this.peerChannels.get(peerId)
    if (
      existing &&
      existing.pc === pc &&
      existing.channel.readyState !== 'closing' &&
      existing.channel.readyState !== 'closed'
    ) {
      return existing.channel
    }

    if (existing) {
      this.detachChannel(existing.channel)
      try {
        existing.channel.close()
      } catch {
        // ignore
      }
      this.peerChannels.delete(peerId)
    }

    // 使用预协商通道（negotiated: true）与固定 SCTP 流 ID：
    // 1. 不触发对端 pc.ondatachannel，完全避免与 Trystero 内部控制通道冲突
    // 2. 独立于群聊信令通道，可精确监控 dataChannel.bufferedAmount 实现 256KB 背压
    const channel = pc.createDataChannel(FILE_DATA_CHANNEL_LABEL, {
      negotiated: true,
      id: FILE_DATA_CHANNEL_ID,
      ordered: true,
    })
    channel.binaryType = 'arraybuffer'
    channel.bufferedAmountLowThreshold = BUFFERED_LOW_WATER_MARK

    channel.onmessage = (event) => {
      this.handleDataChannelMessage(peerId, event.data)
    }
    channel.onclose = () => {
      const current = this.peerChannels.get(peerId)
      if (current?.channel === channel) {
        this.peerChannels.delete(peerId)
      }
      this.failPeerTransfers(peerId, '文件直传通道已关闭')
    }
    channel.onerror = () => {
      const current = this.peerChannels.get(peerId)
      if (current?.channel === channel && channel.readyState === 'closed') {
        this.peerChannels.delete(peerId)
      }
    }

    this.peerChannels.set(peerId, { pc, channel })
    return channel
  }

  private detachChannel(channel: RTCDataChannel): void {
    channel.onmessage = null
    channel.onopen = null
    channel.onclose = null
    channel.onerror = null
    channel.onbufferedamountlow = null
  }

  private async ensureOpenDataChannel(
    peerId: string,
    signal: AbortSignal,
  ): Promise<RTCDataChannel> {
    const channel = this.getOrCreateDataChannel(peerId)
    await waitForChannelOpen(channel, signal)
    return channel
  }

  private failPeerTransfers(peerId: string, reason: string): void {
    for (const outCtx of Array.from(this.outgoingTransfers.values())) {
      if (outCtx.peerId !== peerId) continue
      outCtx.remoteError = reason
      outCtx.controller.abort()
      this.wakeOutgoingWaiters(outCtx)
    }
    for (const inCtx of Array.from(this.incomingTransfers.values())) {
      if (inCtx.peerId !== peerId) continue
      this.abortIncomingContext(inCtx, reason, false)
    }
  }

  // -------------------------------------------------------------------------
  // 3. 下载端：按需拉取单文件 / 整个文件夹（优先流式直写硬盘，不支持则 Blob 降级）
  // -------------------------------------------------------------------------

  private resolveManifestOwnerPeerId(manifest: ShareTreeManifest): string | null {
    if (this.roomService.getPeerConnection(manifest.ownerPeerId)) {
      return manifest.ownerPeerId
    }
    const peerByUser = this.roomService.getPeerByUserId(manifest.ownerId)
    if (peerByUser && this.roomService.getPeerConnection(peerByUser.peerId)) {
      return peerByUser.peerId
    }
    return null
  }

  /**
   * 判断某个共享清单当前是否可在线拉取（排除本机或离线分享者）
   */
  isShareAvailableFromPeer(shareId: string): boolean {
    const manifest = this.manifests.get(shareId)
    if (!manifest) return false
    if (this.localShareFileIds.has(shareId)) return false
    return this.resolveManifestOwnerPeerId(manifest) !== null
  }

  /**
   * 按需拉取单个文件：
   * - 优先在用户手势上下文中调用 window.showSaveFilePicker() 打开磁盘写入流（20GB 零内存堆积）
   * - 若浏览器不支持 File System Access API，自动降级为内存分片合并 Blob 下载
   * - 用户在系统保存对话框点击取消时返回 null，不产生报错
   */
  async downloadFile(shareId: string, fileId: string): Promise<FileTransferTask | null> {
    const manifest = this.manifests.get(shareId)
    if (!manifest) {
      throw new Error('找不到对应的共享文件清单，可能分享方已离线')
    }
    if (this.localShareFileIds.has(shareId)) {
      throw new Error('这是本机分享的文件，无需从远端下载')
    }

    const fileNode = findTreeNodeById(manifest.root, fileId)
    if (!fileNode || fileNode.type !== 'file') {
      throw new Error('目标文件节点不存在')
    }

    const targetPeerId = this.resolveManifestOwnerPeerId(manifest)
    if (!targetPeerId) {
      throw new Error('分享方当前不在线或尚未建立 WebRTC 直连，暂无法下载')
    }

    // 关键：在任何异步网络操作之前，立即在用户手势上下文内弹出系统保存对话框
    let storageMode: 'fs-stream' | 'blob-fallback' = 'blob-fallback'
    let writable: FileSystemWritableFileStreamLike | null = null

    if (isFileSystemAccessSupported()) {
      const win = window as WindowWithFileSystemAccess
      try {
        const handle = await win.showSaveFilePicker!({
          suggestedName: sanitizeFileName(fileNode.name),
        })
        writable = await handle.createWritable()
        storageMode = 'fs-stream'
      } catch (err) {
        if (isAbortError(err)) {
          // 用户主动取消了保存对话框，静默返回
          return null
        }
        throw new Error(
          `无法打开本地文件写入流：${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }

    const ctx = await this.startIncomingFileTransfer({
      manifest,
      fileNode,
      targetPeerId,
      storageMode,
      writable,
    })

    return this.getTaskSnapshot(ctx.transferId)
  }

  /**
   * 按需逐个文件下载整个文件夹（或指定子目录）：
   * - 优先调用 window.showDirectoryPicker() 获取本地目录授权，按 relativePath 逐级建目录并流式写入磁盘
   * - 不支持目录选择器时，自动降级为逐文件 Blob 队列下载
   * - 用户取消目录选择器时返回 null
   */
  async downloadFolder(
    shareId: string,
    directoryNodeId?: string,
  ): Promise<FolderDownloadBatch | null> {
    const manifest = this.manifests.get(shareId)
    if (!manifest) {
      throw new Error('找不到对应的共享文件夹清单')
    }
    if (this.localShareFileIds.has(shareId)) {
      throw new Error('这是本机分享的文件夹，无需从远端下载')
    }

    const targetNode = directoryNodeId
      ? findTreeNodeById(manifest.root, directoryNodeId)
      : manifest.root
    if (!targetNode) {
      throw new Error('目标目录节点不存在')
    }

    const fileNodes = collectFileNodes(targetNode)
    if (fileNodes.length === 0) {
      throw new Error('该文件夹下没有可下载的文件')
    }

    // 若实际只有一个文件且直接就是文件节点，走单文件下载流程
    if (targetNode.type === 'file') {
      await this.downloadFile(shareId, targetNode.id)
      return null
    }

    const targetPeerId = this.resolveManifestOwnerPeerId(manifest)
    if (!targetPeerId) {
      throw new Error('分享方当前不在线或尚未建立 WebRTC 直连，暂无法下载')
    }

    // 关键：在用户手势上下文中优先弹出目录选择器
    let storageMode: 'fs-stream' | 'blob-fallback' = 'blob-fallback'
    let rootDirHandle: FileSystemDirectoryHandleLike | null = null

    if (isDirectoryPickerSupported()) {
      const win = window as WindowWithFileSystemAccess
      try {
        rootDirHandle = await win.showDirectoryPicker!({ mode: 'readwrite' })
        storageMode = 'fs-stream'
      } catch (err) {
        if (isAbortError(err)) {
          return null
        }
        throw new Error(
          `无法获取本地保存目录权限：${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }

    const batchId = generateId()
    const totalBytes = fileNodes.reduce((sum, node) => sum + node.size, 0)
    const now = Date.now()

    const batch: FolderDownloadBatch = {
      batchId,
      shareId,
      rootNodeId: targetNode.id,
      folderName: targetNode.name,
      status: 'waiting',
      storageMode,
      totalFiles: fileNodes.length,
      completedFiles: 0,
      failedFiles: 0,
      totalBytes,
      transferredBytes: 0,
      progress: 0,
      speedBytesPerSec: 0,
      speedMBps: 0,
      startedAt: now,
      updatedAt: now,
    }

    const batchCtx: ActiveBatchContext = {
      batch,
      controller: new AbortController(),
      activeTransferId: null,
      completedBytesBase: 0,
      currentFileTransferred: 0,
    }

    this.folderBatches.set(batchId, batchCtx)
    this.emitBatchesChanged()

    // 异步顺序拉取文件夹内每个文件（不阻塞 UI）
    void this.runFolderDownloadBatch(
      batchCtx,
      manifest,
      targetNode,
      fileNodes,
      targetPeerId,
      rootDirHandle,
    )

    return { ...batch }
  }

  private async runFolderDownloadBatch(
    batchCtx: ActiveBatchContext,
    manifest: ShareTreeManifest,
    targetRootNode: SharedTreeNode,
    fileNodes: SharedTreeNode[],
    initialPeerId: string,
    rootDirHandle: FileSystemDirectoryHandleLike | null,
  ): Promise<void> {
    const { batch, controller } = batchCtx
    const rootPrefix = targetRootNode.relativePath
      ? `${targetRootNode.relativePath.replace(/\/+$/, '')}/`
      : ''

    batch.status = 'transferring'
    batch.updatedAt = Date.now()
    this.emitBatchesChanged()

    try {
      for (const fileNode of fileNodes) {
        if (controller.signal.aborted) {
          throw new DOMException('用户取消文件夹下载', 'AbortError')
        }

        const peerId = this.resolveManifestOwnerPeerId(manifest) ?? initialPeerId
        batch.currentFileName = fileNode.name
        batchCtx.currentFileTransferred = 0
        batch.updatedAt = Date.now()
        this.emitBatchesChanged()

        let writable: FileSystemWritableFileStreamLike | null = null
        if (rootDirHandle) {
          let subRel = fileNode.relativePath
          if (rootPrefix && subRel.startsWith(rootPrefix)) {
            subRel = `${targetRootNode.name}/${subRel.slice(rootPrefix.length)}`
          }
          const segments = normalizeRelativeSegments(subRel, fileNode.name)
          writable = await createNestedFileWritable(rootDirHandle, segments)
        }

        const inCtx = await this.startIncomingFileTransfer({
          manifest,
          fileNode,
          targetPeerId: peerId,
          storageMode: writable ? 'fs-stream' : 'blob-fallback',
          writable,
          batchId: batch.batchId,
        })

        batchCtx.activeTransferId = inCtx.transferId

        try {
          await inCtx.donePromise
          batch.completedFiles += 1
          batchCtx.completedBytesBase += fileNode.size
          batchCtx.currentFileTransferred = 0
          batch.transferredBytes = batchCtx.completedBytesBase
          batch.progress = computeProgress(batch.transferredBytes, batch.totalBytes, 'transferring')
          batch.updatedAt = Date.now()
          this.emitBatchesChanged()
        } catch (err) {
          if (controller.signal.aborted || isAbortError(err)) {
            throw new DOMException('用户取消文件夹下载', 'AbortError')
          }
          batch.failedFiles += 1
          batch.error = err instanceof Error ? err.message : String(err)
          batch.status = 'error'
          batch.speedBytesPerSec = 0
          batch.speedMBps = 0
          batch.updatedAt = Date.now()
          this.emitBatchesChanged()
          return
        } finally {
          batchCtx.activeTransferId = null
        }
      }

      batch.status = 'completed'
      batch.transferredBytes = batch.totalBytes
      batch.progress = 100
      batch.speedBytesPerSec = 0
      batch.speedMBps = 0
      batch.currentFileName = undefined
      batch.updatedAt = Date.now()
      this.emitBatchesChanged()
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) {
        batch.status = 'cancelled'
      } else {
        batch.status = 'error'
        batch.error = err instanceof Error ? err.message : String(err)
      }
      batch.speedBytesPerSec = 0
      batch.speedMBps = 0
      batch.updatedAt = Date.now()
      this.emitBatchesChanged()
    }
  }

  private async startIncomingFileTransfer(params: {
    manifest: ShareTreeManifest
    fileNode: SharedTreeNode
    targetPeerId: string
    storageMode: 'fs-stream' | 'blob-fallback'
    writable: FileSystemWritableFileStreamLike | null
    batchId?: string
  }): Promise<IncomingTransferContext> {
    const { manifest, fileNode, targetPeerId, storageMode, writable, batchId } = params
    const transferId = generateId()
    const now = Date.now()
    const peerInfo = this.roomService.getPeerByPeerId(targetPeerId)
    const peerName = peerInfo?.nickname ?? manifest.ownerName ?? targetPeerId.slice(0, 8)

    let resolveDone!: () => void
    let rejectDone!: (error: Error) => void
    const donePromise = new Promise<void>((resolve, reject) => {
      resolveDone = resolve
      rejectDone = reject
    })
    // 防止外部未 await donePromise（如单文件点击下载）时触发 unhandledrejection
    donePromise.catch(() => {})

    const ctx: IncomingTransferContext = {
      transferId,
      batchId,
      shareId: manifest.shareId,
      fileId: fileNode.id,
      fileName: fileNode.name,
      mimeType: fileNode.mimeType ?? 'application/octet-stream',
      peerId: targetPeerId,
      controller: new AbortController(),
      storageMode,
      writable,
      blobChunks: [],
      totalBytes: fileNode.size,
      writtenBytes: 0,
      expectedSeq: 0,
      lastAckedOffset: 0,
      pendingChunks: [],
      isDraining: false,
      aborted: false,
      settled: false,
      samples: [{ time: now, bytes: 0 }],
      lastEmitAt: 0,
      resolveDone,
      rejectDone,
      donePromise,
    }

    const task: FileTransferTask = {
      transferId,
      ...(batchId ? { batchId } : {}),
      shareId: manifest.shareId,
      fileId: fileNode.id,
      fileName: fileNode.name,
      relativePath: fileNode.relativePath,
      direction: 'download',
      peerId: targetPeerId,
      peerName,
      status: 'waiting',
      storageMode,
      transferredBytes: 0,
      totalBytes: fileNode.size,
      progress: 0,
      speedBytesPerSec: 0,
      speedMBps: 0,
      etaSeconds: null,
      startedAt: now,
      updatedAt: now,
    }

    this.tasks.set(transferId, task)
    this.incomingTransfers.set(transferId, ctx)
    this.ensureSpeedDecayTimer()
    this.emitTasksChanged()

    // 关键顺序：先确保专用二进制 DataChannel 已打开并监听，再发送 REQ_FILE，避免首片丢失
    try {
      await this.ensureOpenDataChannel(targetPeerId, ctx.controller.signal)
      await this.roomService.sendFileRequest(
        {
          transferId,
          shareId: manifest.shareId,
          fileId: fileNode.id,
          offset: 0,
          chunkSize: FILE_CHUNK_SIZE,
          action: 'start',
        },
        targetPeerId,
      )
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      this.abortIncomingContext(ctx, reason, isAbortError(err))
      throw err
    }

    return ctx
  }

  private handleDataChannelMessage(fromPeerId: string, rawData: unknown): void {
    if (!(rawData instanceof ArrayBuffer)) {
      if (ArrayBuffer.isView(rawData)) {
        const copy = new Uint8Array(rawData.byteLength)
        copy.set(new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength))
        this.enqueueDecodedChunk(fromPeerId, copy.buffer)
      }
      return
    }
    this.enqueueDecodedChunk(fromPeerId, rawData)
  }

  private enqueueDecodedChunk(fromPeerId: string, buffer: ArrayBuffer): void {
    const frame = decodeFileChunkFrame(buffer)
    if (!frame) return

    const ctx = this.incomingTransfers.get(frame.transferId)
    if (!ctx || ctx.aborted || ctx.peerId !== fromPeerId || ctx.fileId !== frame.fileId) {
      return
    }

    ctx.pendingChunks.push(frame)
    if (!ctx.isDraining) {
      void this.drainIncomingQueue(ctx)
    }
  }

  private async drainIncomingQueue(ctx: IncomingTransferContext): Promise<void> {
    if (ctx.isDraining) return
    ctx.isDraining = true

    try {
      while (!ctx.aborted && ctx.pendingChunks.length > 0) {
        const chunk = ctx.pendingChunks.shift()!

        if (chunk.seq !== ctx.expectedSeq || chunk.offset !== ctx.writtenBytes) {
          throw new Error(
            `分片序号或偏移不一致（期望 seq=${ctx.expectedSeq}/offset=${ctx.writtenBytes}，实际 seq=${chunk.seq}/offset=${chunk.offset}）`,
          )
        }

        if (chunk.data.byteLength > 0) {
          if (ctx.storageMode === 'fs-stream') {
            if (!ctx.writable) {
              throw new Error('本地文件写入流不可用')
            }
            // 流式直写硬盘：写入完成后该 16KB 分片立即被 GC 回收，零内存堆积
            await ctx.writable.write(chunk.data)
          } else {
            ctx.blobChunks.push(chunk.data)
          }
          ctx.writtenBytes += chunk.data.byteLength
        }

        if (ctx.aborted) break

        ctx.expectedSeq += 1
        const now = Date.now()
        this.updateIncomingProgress(ctx, now, chunk.eof)

        // 滑动窗口 ACK 确认：每落盘 512KB 向发送端推进确认水位
        if (!chunk.eof && ctx.writtenBytes - ctx.lastAckedOffset >= ACK_STEP_BYTES) {
          ctx.lastAckedOffset = ctx.writtenBytes
          void this.roomService
            .sendFileAck(
              {
                transferId: ctx.transferId,
                fileId: ctx.fileId,
                ackedSeq: chunk.seq,
                ackedOffset: ctx.writtenBytes,
                status: 'ok',
              },
              ctx.peerId,
            )
            .catch(() => {})
        }

        if (chunk.eof) {
          if (ctx.writtenBytes !== ctx.totalBytes) {
            throw new Error(
              `文件完整性校验失败：期望 ${ctx.totalBytes} 字节，实际接收 ${ctx.writtenBytes} 字节`,
            )
          }

          if (ctx.storageMode === 'fs-stream' && ctx.writable) {
            const writable = ctx.writable
            ctx.writable = null
            await writable.close()
          } else {
            const chunks = ctx.blobChunks
            ctx.blobChunks = []
            triggerBlobDownload(chunks, ctx.fileName, ctx.mimeType)
          }

          this.completeIncomingContext(ctx, chunk.seq)
          return
        }
      }
    } catch (err) {
      if (!ctx.aborted) {
        const message = err instanceof Error ? err.message : String(err)
        this.abortIncomingContext(ctx, message, false)
        void this.roomService
          .sendFileAck(
            {
              transferId: ctx.transferId,
              fileId: ctx.fileId,
              ackedOffset: ctx.writtenBytes,
              status: 'error',
              reason: message,
            },
            ctx.peerId,
          )
          .catch(() => {})
      }
    } finally {
      ctx.isDraining = false

      // 若在写盘期间被中止，确保在 drain 完全退出后安全 abort 写入流，避免 locked stream 报错
      if (ctx.aborted && ctx.writable) {
        const writable = ctx.writable
        ctx.writable = null
        void writable.abort().catch(() => {})
      }
    }
  }

  private updateIncomingProgress(
    ctx: IncomingTransferContext,
    now: number,
    forceEmit: boolean,
  ): void {
    const task = this.tasks.get(ctx.transferId)
    if (!task || !isActiveStatus(task.status)) return

    const speedBps = recordSpeedSample(ctx.samples, now, ctx.writtenBytes, task.startedAt)
    const speedMBps = speedBps / (1024 * 1024)
    const remaining = Math.max(0, ctx.totalBytes - ctx.writtenBytes)

    task.status = 'transferring'
    task.transferredBytes = ctx.writtenBytes
    task.progress = computeProgress(ctx.writtenBytes, ctx.totalBytes, 'transferring')
    task.speedBytesPerSec = speedBps
    task.speedMBps = speedMBps
    task.etaSeconds = speedBps > 0 ? remaining / speedBps : null
    task.updatedAt = now

    if (ctx.batchId) {
      const batchCtx = this.folderBatches.get(ctx.batchId)
      if (batchCtx && isActiveStatus(batchCtx.batch.status)) {
        batchCtx.currentFileTransferred = ctx.writtenBytes
        const batchTransferred = Math.min(
          batchCtx.batch.totalBytes,
          batchCtx.completedBytesBase + ctx.writtenBytes,
        )
        batchCtx.batch.transferredBytes = batchTransferred
        batchCtx.batch.progress = computeProgress(
          batchTransferred,
          batchCtx.batch.totalBytes,
          'transferring',
        )
        batchCtx.batch.speedBytesPerSec = speedBps
        batchCtx.batch.speedMBps = speedMBps
        batchCtx.batch.updatedAt = now
      }
    }

    if (forceEmit || now - ctx.lastEmitAt >= PROGRESS_EMIT_INTERVAL_MS) {
      ctx.lastEmitAt = now
      this.emitTasksChanged()
      if (ctx.batchId) {
        this.emitBatchesChanged()
      }
    }
  }

  private completeIncomingContext(ctx: IncomingTransferContext, finalSeq: number): void {
    const now = Date.now()
    ctx.settled = true
    this.incomingTransfers.delete(ctx.transferId)

    const task = this.tasks.get(ctx.transferId)
    if (task) {
      task.status = 'completed'
      task.transferredBytes = ctx.totalBytes
      task.progress = 100
      task.speedBytesPerSec = 0
      task.speedMBps = 0
      task.etaSeconds = 0
      task.updatedAt = now
      task.completedAt = now
    }

    void this.roomService
      .sendFileAck(
        {
          transferId: ctx.transferId,
          fileId: ctx.fileId,
          ackedSeq: finalSeq,
          ackedOffset: ctx.writtenBytes,
          status: 'complete',
        },
        ctx.peerId,
      )
      .catch(() => {})

    ctx.resolveDone()
    this.emitTasksChanged()
    this.maybeStopSpeedDecayTimer()
  }

  private abortIncomingContext(
    ctx: IncomingTransferContext,
    reason: string,
    asCancelled: boolean,
  ): void {
    if (ctx.settled) return
    ctx.aborted = true
    ctx.settled = true
    ctx.controller.abort()
    ctx.pendingChunks.length = 0
    ctx.blobChunks.length = 0
    this.incomingTransfers.delete(ctx.transferId)

    // 如果当前没有正在执行的 writable.write()，立刻释放写入流；否则在 drainIncomingQueue 的 finally 中释放
    if (!ctx.isDraining && ctx.writable) {
      const writable = ctx.writable
      ctx.writable = null
      void writable.abort().catch(() => {})
    }

    const now = Date.now()
    const task = this.tasks.get(ctx.transferId)
    if (task && isActiveStatus(task.status)) {
      task.status = asCancelled ? 'cancelled' : 'error'
      task.speedBytesPerSec = 0
      task.speedMBps = 0
      task.etaSeconds = null
      task.updatedAt = now
      if (!asCancelled) {
        task.error = reason
      }
    }

    ctx.rejectDone(asCancelled ? new DOMException(reason, 'AbortError') : new Error(reason))
    this.emitTasksChanged()
    this.maybeStopSpeedDecayTimer()
  }

  // -------------------------------------------------------------------------
  // 4. 上传端：响应 REQ_FILE，按 16KB 切片并执行 256KB bufferedAmount 背压 + 滑动窗口流控
  // -------------------------------------------------------------------------

  private handleIncomingReqFile(signal: ReqFileSignal, fromPeerId: string): void {
    if (
      !signal ||
      typeof signal.transferId !== 'string' ||
      typeof signal.fileId !== 'string' ||
      typeof signal.shareId !== 'string'
    ) {
      return
    }

    // 处理对端发来的取消请求
    if (signal.action === 'cancel') {
      const existing = this.outgoingTransfers.get(signal.transferId)
      if (existing && existing.peerId === fromPeerId) {
        existing.remoteCancelled = true
        existing.controller.abort()
        this.wakeOutgoingWaiters(existing)
      }
      return
    }

    // 去重忽略重复的开始请求
    if (this.outgoingTransfers.has(signal.transferId)) {
      return
    }

    const file = this.localFiles.get(signal.fileId)
    if (!file) {
      void this.roomService
        .sendFileAck(
          {
            transferId: signal.transferId,
            fileId: signal.fileId,
            ackedOffset: 0,
            status: 'error',
            reason: '文件不存在或分享方已刷新页面',
          },
          fromPeerId,
        )
        .catch(() => {})
      return
    }

    const manifest = this.manifests.get(signal.shareId)
    const fileNode = manifest ? findTreeNodeById(manifest.root, signal.fileId) : null
    const relativePath = fileNode?.relativePath ?? file.webkitRelativePath ?? file.name
    const startOffset =
      typeof signal.offset === 'number' && Number.isFinite(signal.offset) && signal.offset >= 0
        ? Math.floor(signal.offset)
        : 0

    if (file.size > 0 && startOffset >= file.size) {
      void this.roomService
        .sendFileAck(
          {
            transferId: signal.transferId,
            fileId: signal.fileId,
            ackedOffset: file.size,
            status: 'error',
            reason: '请求的文件起始偏移量超出文件大小',
          },
          fromPeerId,
        )
        .catch(() => {})
      return
    }

    const requestedChunkSize =
      typeof signal.chunkSize === 'number' && Number.isFinite(signal.chunkSize)
        ? Math.floor(signal.chunkSize)
        : FILE_CHUNK_SIZE
    const chunkSize = Math.max(MIN_CHUNK_SIZE, Math.min(requestedChunkSize, MAX_CHUNK_SIZE))

    void this.runOutgoingFileTransfer({
      transferId: signal.transferId,
      shareId: signal.shareId,
      fileId: signal.fileId,
      file,
      relativePath,
      peerId: fromPeerId,
      startOffset,
      chunkSize,
    })
  }

  private async runOutgoingFileTransfer(params: {
    transferId: string
    shareId: string
    fileId: string
    file: File
    relativePath: string
    peerId: string
    startOffset: number
    chunkSize: number
  }): Promise<void> {
    const { transferId, shareId, fileId, file, relativePath, peerId, startOffset, chunkSize } =
      params
    const now = Date.now()
    const peerInfo = this.roomService.getPeerByPeerId(peerId)
    const peerName = peerInfo?.nickname ?? peerId.slice(0, 8)

    const outCtx: OutgoingTransferContext = {
      transferId,
      shareId,
      fileId,
      peerId,
      controller: new AbortController(),
      totalBytes: file.size,
      ackedOffset: startOffset,
      completeReceived: false,
      ackWaiters: new Set(),
      completeWaiters: new Set(),
      samples: [{ time: now, bytes: startOffset }],
      lastEmitAt: 0,
      remoteError: null,
      remoteCancelled: false,
    }

    const task: FileTransferTask = {
      transferId,
      shareId,
      fileId,
      fileName: file.name,
      relativePath,
      direction: 'upload',
      peerId,
      peerName,
      status: 'waiting',
      storageMode: 'sender-disk',
      transferredBytes: startOffset,
      totalBytes: file.size,
      progress: computeProgress(startOffset, file.size, 'waiting'),
      speedBytesPerSec: 0,
      speedMBps: 0,
      etaSeconds: null,
      startedAt: now,
      updatedAt: now,
    }

    this.outgoingTransfers.set(transferId, outCtx)
    this.tasks.set(transferId, task)
    this.ensureSpeedDecayTimer()
    this.emitTasksChanged()

    try {
      const channel = await this.ensureOpenDataChannel(peerId, outCtx.controller.signal)

      // 兼容底层 SCTP 最大消息尺寸限制
      const pc = this.roomService.getPeerConnection(peerId)
      const sctpMax = pc?.sctp?.maxMessageSize
      const effectiveChunkSize =
        typeof sctpMax === 'number' && Number.isFinite(sctpMax) && sctpMax > 1024
          ? Math.min(chunkSize, Math.max(MIN_CHUNK_SIZE, Math.floor(sctpMax - 512)))
          : chunkSize

      task.status = 'transferring'
      task.updatedAt = Date.now()
      this.emitTasksChanged()

      if (file.size === 0) {
        // 0 字节空文件：发送单个 EOF 空帧
        await this.sendChunkWithBackpressure(
          channel,
          outCtx,
          {
            transferId,
            fileId,
            seq: 0,
            offset: 0,
            byteLength: 0,
            eof: true,
          },
          new ArrayBuffer(0),
        )
      } else {
        let offset = startOffset
        let seq = 0

        while (offset < file.size) {
          if (outCtx.controller.signal.aborted) {
            throw new DOMException('传输已取消', 'AbortError')
          }

          // 背压控制 1：检查 WebRTC DataChannel bufferedAmount，超 256KB 暂停读取并等待排空至 64KB
          if (channel.bufferedAmount >= BUFFERED_HIGH_WATER_MARK) {
            await waitForBufferedAmountLow(
              channel,
              BUFFERED_LOW_WATER_MARK,
              outCtx.controller.signal,
            )
          }

          // 背压控制 2：检查端到端滑动窗口（防止接收方慢速硬盘导致内存堆积）
          while (offset - outCtx.ackedOffset >= ACK_WINDOW_BYTES) {
            await this.waitForAckAdvance(outCtx)
          }

          if (outCtx.controller.signal.aborted) {
            throw new DOMException('传输已取消', 'AbortError')
          }

          // 按需分片读取 16KB（File.slice 不预读整个 20GB 文件）
          const end = Math.min(offset + effectiveChunkSize, file.size)
          const chunkBuffer = await file.slice(offset, end).arrayBuffer()

          if (outCtx.controller.signal.aborted) {
            throw new DOMException('传输已取消', 'AbortError')
          }

          const eof = end >= file.size
          await this.sendChunkWithBackpressure(
            channel,
            outCtx,
            {
              transferId,
              fileId,
              seq,
              offset,
              byteLength: chunkBuffer.byteLength,
              eof,
            },
            chunkBuffer,
          )

          offset = end
          seq += 1

          const tickNow = Date.now()
          this.updateOutgoingProgress(outCtx, offset, tickNow, eof)
        }
      }

      // 等待接收端完成硬盘落盘并回传 FILE_ACK (complete)
      await this.waitForCompletionAck(outCtx)

      const finishNow = Date.now()
      task.status = 'completed'
      task.transferredBytes = file.size
      task.progress = 100
      task.speedBytesPerSec = 0
      task.speedMBps = 0
      task.etaSeconds = 0
      task.updatedAt = finishNow
      task.completedAt = finishNow
    } catch (err) {
      const finishNow = Date.now()
      if (outCtx.remoteError) {
        task.status = 'error'
        task.error = outCtx.remoteError
      } else if (outCtx.remoteCancelled || outCtx.controller.signal.aborted || isAbortError(err)) {
        task.status = 'cancelled'
      } else {
        const message = err instanceof Error ? err.message : String(err)
        task.status = 'error'
        task.error = message
        void this.roomService
          .sendFileAck(
            {
              transferId,
              fileId,
              ackedOffset: task.transferredBytes,
              status: 'error',
              reason: message,
            },
            peerId,
          )
          .catch(() => {})
      }
      task.speedBytesPerSec = 0
      task.speedMBps = 0
      task.etaSeconds = null
      task.updatedAt = finishNow
    } finally {
      this.outgoingTransfers.delete(transferId)
      this.wakeOutgoingWaiters(outCtx)
      this.emitTasksChanged()
      this.maybeStopSpeedDecayTimer()
    }
  }

  private async sendChunkWithBackpressure(
    channel: RTCDataChannel,
    outCtx: OutgoingTransferContext,
    meta: FileChunkMeta,
    payload: ArrayBuffer,
  ): Promise<void> {
    const frame = encodeFileChunkFrame(meta, payload)

    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (outCtx.controller.signal.aborted) {
        throw new DOMException('传输已取消', 'AbortError')
      }
      if (channel.readyState !== 'open') {
        throw new Error('文件直传通道已断开')
      }
      if (channel.bufferedAmount >= BUFFERED_HIGH_WATER_MARK) {
        await waitForBufferedAmountLow(
          channel,
          BUFFERED_LOW_WATER_MARK,
          outCtx.controller.signal,
        )
      }

      try {
        channel.send(frame)
        return
      } catch (err) {
        if (channel.readyState !== 'open' || attempt === 3) {
          throw err instanceof Error ? err : new Error(String(err))
        }
        await waitForBufferedAmountLow(
          channel,
          BUFFERED_LOW_WATER_MARK,
          outCtx.controller.signal,
        )
      }
    }
  }

  private waitForAckAdvance(outCtx: OutgoingTransferContext): Promise<void> {
    if (outCtx.controller.signal.aborted) {
      return Promise.reject(new DOMException('传输已取消', 'AbortError'))
    }
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        outCtx.ackWaiters.delete(onWake)
        outCtx.controller.signal.removeEventListener('abort', onAbort)
      }
      const onWake = () => {
        cleanup()
        if (outCtx.controller.signal.aborted) {
          reject(new DOMException('传输已取消', 'AbortError'))
        } else {
          resolve()
        }
      }
      const onAbort = () => {
        cleanup()
        reject(new DOMException('传输已取消', 'AbortError'))
      }

      outCtx.ackWaiters.add(onWake)
      outCtx.controller.signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  private waitForCompletionAck(outCtx: OutgoingTransferContext): Promise<void> {
    if (outCtx.completeReceived) {
      return Promise.resolve()
    }
    if (outCtx.controller.signal.aborted) {
      return Promise.reject(new DOMException('传输已取消', 'AbortError'))
    }

    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null
      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        outCtx.completeWaiters.delete(onWake)
        outCtx.controller.signal.removeEventListener('abort', onAbort)
      }
      const onWake = () => {
        cleanup()
        if (outCtx.completeReceived) {
          resolve()
        } else {
          reject(new DOMException('传输已取消', 'AbortError'))
        }
      }
      const onAbort = () => {
        cleanup()
        reject(new DOMException('传输已取消', 'AbortError'))
      }

      outCtx.completeWaiters.add(onWake)
      outCtx.controller.signal.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => {
        cleanup()
        reject(new Error('等待接收方落盘确认超时'))
      }, COMPLETION_ACK_TIMEOUT_MS)
    })
  }

  private wakeOutgoingWaiters(outCtx: OutgoingTransferContext): void {
    for (const wake of Array.from(outCtx.ackWaiters)) {
      wake()
    }
    for (const wake of Array.from(outCtx.completeWaiters)) {
      wake()
    }
  }

  private updateOutgoingProgress(
    outCtx: OutgoingTransferContext,
    sentBytes: number,
    now: number,
    forceEmit: boolean,
  ): void {
    const task = this.tasks.get(outCtx.transferId)
    if (!task || !isActiveStatus(task.status)) return

    const speedBps = recordSpeedSample(outCtx.samples, now, sentBytes, task.startedAt)
    const speedMBps = speedBps / (1024 * 1024)
    const remaining = Math.max(0, outCtx.totalBytes - sentBytes)

    task.status = 'transferring'
    task.transferredBytes = sentBytes
    task.progress = computeProgress(sentBytes, outCtx.totalBytes, 'transferring')
    task.speedBytesPerSec = speedBps
    task.speedMBps = speedMBps
    task.etaSeconds = speedBps > 0 ? remaining / speedBps : null
    task.updatedAt = now

    if (forceEmit || now - outCtx.lastEmitAt >= PROGRESS_EMIT_INTERVAL_MS) {
      outCtx.lastEmitAt = now
      this.emitTasksChanged()
    }
  }

  // -------------------------------------------------------------------------
  // 5. FILE_ACK 信令处理（流控推进 / 完成确认 / 异常与取消同步）
  // -------------------------------------------------------------------------

  private handleIncomingFileAck(signal: FileAckSignal, fromPeerId: string): void {
    if (!signal || typeof signal.transferId !== 'string') return

    // 先检查是否为发送端收到的接收端确认
    const outCtx = this.outgoingTransfers.get(signal.transferId)
    if (outCtx && outCtx.peerId === fromPeerId) {
      if (signal.status === 'ok') {
        if (typeof signal.ackedOffset === 'number' && Number.isFinite(signal.ackedOffset)) {
          outCtx.ackedOffset = Math.max(outCtx.ackedOffset, signal.ackedOffset)
        }
        for (const wake of Array.from(outCtx.ackWaiters)) {
          wake()
        }
        return
      }

      if (signal.status === 'complete') {
        outCtx.ackedOffset = outCtx.totalBytes
        outCtx.completeReceived = true
        this.wakeOutgoingWaiters(outCtx)
        return
      }

      if (signal.status === 'cancelled') {
        outCtx.remoteCancelled = true
        outCtx.controller.abort()
        this.wakeOutgoingWaiters(outCtx)
        return
      }

      if (signal.status === 'error') {
        outCtx.remoteError = signal.reason || '接收端写入文件失败'
        outCtx.controller.abort()
        this.wakeOutgoingWaiters(outCtx)
        return
      }
    }

    // 再检查是否为接收端收到的发送端取消/异常通知
    const inCtx = this.incomingTransfers.get(signal.transferId)
    if (inCtx && inCtx.peerId === fromPeerId) {
      if (signal.status === 'cancelled') {
        this.abortIncomingContext(inCtx, signal.reason || '分享方已取消发送', true)
      } else if (signal.status === 'error') {
        this.abortIncomingContext(inCtx, signal.reason || '分享方读取文件失败', false)
      }
    }
  }

  // -------------------------------------------------------------------------
  // 6. 任务取消与速率衰减定时器
  // -------------------------------------------------------------------------

  /**
   * 取消单个上传或下载传输任务
   */
  cancelTransfer(transferId: string): void {
    const outCtx = this.outgoingTransfers.get(transferId)
    if (outCtx) {
      outCtx.controller.abort()
      this.wakeOutgoingWaiters(outCtx)
      void this.roomService
        .sendFileAck(
          {
            transferId: outCtx.transferId,
            fileId: outCtx.fileId,
            ackedOffset: this.tasks.get(transferId)?.transferredBytes ?? 0,
            status: 'cancelled',
            reason: '分享方已取消发送',
          },
          outCtx.peerId,
        )
        .catch(() => {})
      return
    }

    const inCtx = this.incomingTransfers.get(transferId)
    if (inCtx) {
      const written = inCtx.writtenBytes
      const peerId = inCtx.peerId
      const shareId = inCtx.shareId
      const fileId = inCtx.fileId
      this.abortIncomingContext(inCtx, '用户已取消下载', true)

      void this.roomService
        .sendFileRequest(
          {
            transferId,
            shareId,
            fileId,
            offset: written,
            chunkSize: FILE_CHUNK_SIZE,
            action: 'cancel',
          },
          peerId,
        )
        .catch(() => {})
      void this.roomService
        .sendFileAck(
          {
            transferId,
            fileId,
            ackedOffset: written,
            status: 'cancelled',
            reason: '接收方已取消下载',
          },
          peerId,
        )
        .catch(() => {})
    }
  }

  /**
   * 取消整个文件夹批量下载任务
   */
  cancelFolderBatch(batchId: string): void {
    const batchCtx = this.folderBatches.get(batchId)
    if (!batchCtx) return

    batchCtx.controller.abort()
    if (batchCtx.activeTransferId) {
      this.cancelTransfer(batchCtx.activeTransferId)
    }

    if (isActiveStatus(batchCtx.batch.status)) {
      batchCtx.batch.status = 'cancelled'
      batchCtx.batch.speedBytesPerSec = 0
      batchCtx.batch.speedMBps = 0
      batchCtx.batch.updatedAt = Date.now()
      this.emitBatchesChanged()
    }
  }

  private ensureSpeedDecayTimer(): void {
    if (this.speedDecayTimer !== null) return
    this.speedDecayTimer = setInterval(() => {
      const now = Date.now()
      let taskDirty = false
      let batchDirty = false

      for (const task of this.tasks.values()) {
        if (!isActiveStatus(task.status)) continue
        if (task.speedBytesPerSec > 0 && now - task.updatedAt > SPEED_WINDOW_MS) {
          task.speedBytesPerSec = 0
          task.speedMBps = 0
          task.etaSeconds = null
          taskDirty = true
        }
      }

      for (const batchCtx of this.folderBatches.values()) {
        if (!isActiveStatus(batchCtx.batch.status)) continue
        if (
          batchCtx.batch.speedBytesPerSec > 0 &&
          now - batchCtx.batch.updatedAt > SPEED_WINDOW_MS
        ) {
          batchCtx.batch.speedBytesPerSec = 0
          batchCtx.batch.speedMBps = 0
          batchDirty = true
        }
      }

      if (taskDirty) this.emitTasksChanged()
      if (batchDirty) this.emitBatchesChanged()
      this.maybeStopSpeedDecayTimer()
    }, SPEED_DECAY_TICK_MS)
  }

  private maybeStopSpeedDecayTimer(): void {
    if (this.outgoingTransfers.size === 0 && this.incomingTransfers.size === 0) {
      this.stopSpeedDecayTimer()
    }
  }

  private stopSpeedDecayTimer(): void {
    if (this.speedDecayTimer !== null) {
      clearInterval(this.speedDecayTimer)
      this.speedDecayTimer = null
    }
  }

  // -------------------------------------------------------------------------
  // 7. 只读状态查询与订阅接口（供 UI 层使用）
  // -------------------------------------------------------------------------

  getManifests(): ShareTreeManifest[] {
    return Array.from(this.manifests.values()).sort((a, b) => b.createdAt - a.createdAt)
  }

  getManifestById(shareId: string): ShareTreeManifest | undefined {
    return this.manifests.get(shareId)
  }

  isLocalShare(shareId: string): boolean {
    return this.localShareFileIds.has(shareId)
  }

  getTasks(): FileTransferTask[] {
    return Array.from(this.tasks.values())
      .map((task) => ({ ...task }))
      .sort((a, b) => b.startedAt - a.startedAt)
  }

  getTaskSnapshot(transferId: string): FileTransferTask | null {
    const task = this.tasks.get(transferId)
    return task ? { ...task } : null
  }

  getFolderBatches(): FolderDownloadBatch[] {
    return Array.from(this.folderBatches.values())
      .map((ctx) => ({ ...ctx.batch }))
      .sort((a, b) => b.startedAt - a.startedAt)
  }

  onManifestsChange(listener: ManifestsListener): Unsubscribe {
    this.manifestsListeners.add(listener)
    return () => {
      this.manifestsListeners.delete(listener)
    }
  }

  onTasksChange(listener: TasksListener): Unsubscribe {
    this.tasksListeners.add(listener)
    return () => {
      this.tasksListeners.delete(listener)
    }
  }

  onBatchesChange(listener: BatchesListener): Unsubscribe {
    this.batchesListeners.add(listener)
    return () => {
      this.batchesListeners.delete(listener)
    }
  }

  private emitManifestsChanged(): void {
    const snapshot = this.getManifests()
    for (const listener of this.manifestsListeners) {
      try {
        listener(snapshot)
      } catch (err) {
        console.error('[fileTransfer] manifests listener error:', err)
      }
    }
  }

  private emitTasksChanged(): void {
    const snapshot = this.getTasks()
    for (const listener of this.tasksListeners) {
      try {
        listener(snapshot)
      } catch (err) {
        console.error('[fileTransfer] tasks listener error:', err)
      }
    }
  }

  private emitBatchesChanged(): void {
    const snapshot = this.getFolderBatches()
    for (const listener of this.batchesListeners) {
      try {
        listener(snapshot)
      } catch (err) {
        console.error('[fileTransfer] batches listener error:', err)
      }
    }
  }
}

export const fileTransfer = new FileTransferService(p2pRoom)
