/**
 * PeerDrop Group 全局协议与数据模型定义（Single Source of Truth）
 *
 * 约束：
 * - 纯 TypeScript 类型与协议常量，不包含任何运行时副作用逻辑，不依赖 React 或业务模块。
 * - 适配 TypeScript `verbatimModuleSyntax` 与 `erasableSyntaxOnly`。
 * - JSON 信令载荷严格满足 trystero 0.27.x `JsonSerializable` 约束。
 */

// ---------------------------------------------------------------------------
// 1. 协议常量
// ---------------------------------------------------------------------------

export const PROTOCOL_VERSION = 1 as const

export const IDENTITY_BUNDLE_VERSION = 1 as const

export const IDENTITY_STORAGE_KEY = 'peer-drop:identity:v1' as const

export const ROOM_HISTORY_STORAGE_PREFIX = 'peer-drop:history:v1:' as const

export const ROOM_NAMESPACE_SALT = 'peer-drop-group:v1' as const

export const TRYSTERO_APP_ID = 'peer-drop-group-v1' as const

export const MAX_CACHED_HISTORY_MESSAGES = 100 as const

export const FILE_CHUNK_SIZE = 16 * 1024 // 16KB 固定分片

export const BUFFERED_HIGH_WATER_MARK = 256 * 1024 // 256KB 发送背压高水位

export const BUFFERED_LOW_WATER_MARK = 64 * 1024 // 64KB 发送背压恢复低水位

export const SIGNAL_TYPE = {
  CHAT_MSG: 'CHAT_MSG',
  SYNC_HISTORY: 'SYNC_HISTORY',
  SHARE_TREE: 'SHARE_TREE',
  REQ_FILE: 'REQ_FILE',
  FILE_CHUNK: 'FILE_CHUNK',
  FILE_ACK: 'FILE_ACK',
} as const

export type SignalType = (typeof SIGNAL_TYPE)[keyof typeof SIGNAL_TYPE]

/**
 * Trystero 0.27.x action namespace 常量（每项均 <= 32 字节 UTF-8）
 */
export const ACTION_NAMESPACE = {
  PEER_IDENTITY: 'PEER_IDENT',
  CHAT_MSG: SIGNAL_TYPE.CHAT_MSG,
  SYNC_HISTORY: SIGNAL_TYPE.SYNC_HISTORY,
  SHARE_TREE: SIGNAL_TYPE.SHARE_TREE,
  REQ_FILE: SIGNAL_TYPE.REQ_FILE,
  FILE_CHUNK: SIGNAL_TYPE.FILE_CHUNK,
  FILE_ACK: SIGNAL_TYPE.FILE_ACK,
} as const

export type ActionNamespace = (typeof ACTION_NAMESPACE)[keyof typeof ACTION_NAMESPACE]

// ---------------------------------------------------------------------------
// 2. 本地密钥身份与成员公开身份类型
// ---------------------------------------------------------------------------

/**
 * 标准化的 ECDSA P-256 公钥 JWK（与 Web Crypto JsonWebKey 兼容且严格可 JSON 序列化）
 */
export interface EcPublicKeyJwk {
  kty: 'EC'
  crv: 'P-256'
  x: string
  y: string
}

/**
 * 标准化的 ECDSA P-256 私钥 JWK
 */
export interface EcPrivateKeyJwk extends EcPublicKeyJwk {
  d: string
}

/**
 * 本地持久化的完整用户身份（含私钥，严禁对外广播）
 */
export interface LocalIdentity {
  /** 公钥 SHA-256 派生的不可伪造指纹 ID */
  id: string
  /** 用户昵称 */
  nickname: string
  /** 头像背景色（HEX 颜色值） */
  avatarColor: string
  /** ECDSA P-256 公钥 JWK */
  publicKeyJwk: EcPublicKeyJwk
  /** ECDSA P-256 私钥 JWK */
  privateKeyJwk: EcPrivateKeyJwk
  /** 创建时间戳（毫秒） */
  createdAt: number
}

/**
 * 对外广播和展示的群成员公开身份（严禁包含私钥字段）
 */
export interface PeerIdentity {
  /** 公钥指纹 ID（userId） */
  id: string
  /** Trystero WebRTC 会话节点 ID */
  peerId: string
  /** 成员昵称 */
  nickname: string
  /** 头像背景色 */
  avatarColor: string
  /** ECDSA P-256 公钥 JWK */
  publicKeyJwk: EcPublicKeyJwk
  /** 当前是否在线 */
  online: boolean
  /** 加入房间时间戳（毫秒） */
  joinedAt: number
}

/**
 * 节点连接后交换的带签名身份声明（防伪造 id/nickname）
 */
export interface SignedPeerIdentity {
  id: string
  peerId: string
  nickname: string
  avatarColor: string
  publicKeyJwk: EcPublicKeyJwk
  joinedAt: number
  timestamp: number
  signature: string
}

/**
 * 跨设备导入/导出的版本化密钥包结构
 */
export interface ExportedIdentityBundle {
  version: typeof IDENTITY_BUNDLE_VERSION
  identity: LocalIdentity
}

// ---------------------------------------------------------------------------
// 3. 群聊消息与历史同步类型
// ---------------------------------------------------------------------------

export type ChatMessageKind = 'text' | 'share' | 'system'

/**
 * 群聊消息体（自包含发送者公钥与数字签名，支持离线历史消息独立验签）
 */
export interface ChatMessage {
  /** 消息唯一 UUID */
  id: string
  /** 所属派生 roomId */
  roomId: string
  /** 发送者公钥指纹 ID */
  senderId: string
  /** 发送者昵称 */
  senderName: string
  /** 发送者头像色 */
  senderAvatarColor: string
  /** 发送者 ECDSA P-256 公钥 JWK（用于验签与指纹一致性校验） */
  senderPublicKeyJwk: EcPublicKeyJwk
  /** 消息类型 */
  kind: ChatMessageKind
  /** 文本内容或共享摘要 */
  content: string
  /** 若为文件/文件夹共享消息，关联对应 ShareTreeManifest.shareId */
  shareTreeId?: string
  /** 发送时间戳（毫秒） */
  timestamp: number
  /** ECDSA P-256 SHA-256 签名（Base64URL） */
  signature: string
}

/**
 * 历史消息同步请求载荷
 */
export interface HistorySyncRequest {
  mode: 'request'
  /** 请求方已缓存的消息 ID 集合（用于增量补齐） */
  knownMessageIds: string[]
  /** 可选：仅拉取该时间戳之后的消息 */
  sinceTimestamp?: number
  /** 请求返回的最大条数（默认 100） */
  limit: number
}

/**
 * 历史消息同步响应载荷
 */
export interface HistorySyncResponse {
  mode: 'response'
  /** 补发的历史消息列表（接收方逐条验签后合并） */
  messages: ChatMessage[]
}

export type HistorySyncPayload = HistorySyncRequest | HistorySyncResponse

// ---------------------------------------------------------------------------
// 4. 共享文件夹目录树节点与清单类型
// ---------------------------------------------------------------------------

export type SharedTreeNodeType = 'file' | 'directory'

/**
 * 共享文件或文件夹目录树的递归节点（纯元数据，严禁携带文件内容）
 */
export interface SharedTreeNode {
  /** 文件唯一标识（fileId）或目录节点唯一标识 */
  id: string
  /** 文件名或目录名 */
  name: string
  /** 节点类型 */
  type: SharedTreeNodeType
  /** 相对共享根目录的路径（统一使用 '/' 分隔） */
  relativePath: string
  /** 文件字节数；目录为其所有子文件的总字节数 */
  size: number
  /** 文件最后修改时间（毫秒时间戳） */
  lastModified?: number
  /** 文件 MIME 类型 */
  mimeType?: string
  /** 目录子节点列表 */
  children?: SharedTreeNode[]
}

/**
 * 单次文件/文件夹共享发布的清单元数据
 */
export interface ShareTreeManifest {
  /** 本次共享的唯一 ID */
  shareId: string
  /** 分享方公钥指纹 ID */
  ownerId: string
  /** 分享方当前 Trystero peerId */
  ownerPeerId: string
  /** 分享方昵称 */
  ownerName?: string
  /** 共享根目录或单文件名称 */
  rootName: string
  /** 共享包含的文件总数 */
  totalFiles: number
  /** 共享总字节数 */
  totalBytes: number
  /** 发布时间戳（毫秒） */
  createdAt: number
  /** 目录树根节点 */
  root: SharedTreeNode
}

// ---------------------------------------------------------------------------
// 5. P2P 信令指令可辨识联合类型
// ---------------------------------------------------------------------------

/** 实时群聊文本/共享/系统消息广播 */
export interface ChatMsgSignal {
  type: typeof SIGNAL_TYPE.CHAT_MSG
  message: ChatMessage
}

/** 群聊历史消息同步请求/响应 */
export interface SyncHistorySignal {
  type: typeof SIGNAL_TYPE.SYNC_HISTORY
  payload: HistorySyncPayload
}

/** 共享文件/文件夹目录树元数据广播 */
export interface ShareTreeSignal {
  type: typeof SIGNAL_TYPE.SHARE_TREE
  manifest: ShareTreeManifest
}

export type FileRequestAction = 'start' | 'cancel'

/** 下载方向分享方发起文件分片拉取或取消请求 */
export interface ReqFileSignal {
  type: typeof SIGNAL_TYPE.REQ_FILE
  transferId: string
  shareId: string
  fileId: string
  offset: number
  chunkSize: number
  action?: FileRequestAction
}

/** 文件分片帧头元数据（可单独通过 JSON 或二进制帧头传输） */
export interface FileChunkMeta {
  transferId: string
  fileId: string
  seq: number
  offset: number
  byteLength: number
  eof: boolean
}

/** 分享方发送的 16KB 文件数据分片 */
export interface FileChunkSignal extends FileChunkMeta {
  type: typeof SIGNAL_TYPE.FILE_CHUNK
  data: ArrayBuffer | Uint8Array
}

export type FileAckStatus = 'ok' | 'complete' | 'error' | 'cancelled'

/** 接收方返回的流控与传输状态确认 */
export interface FileAckSignal {
  type: typeof SIGNAL_TYPE.FILE_ACK
  transferId: string
  fileId: string
  ackedSeq?: number
  ackedOffset: number
  status: FileAckStatus
  reason?: string
}

/**
 * 全量 P2P 信令指令可辨识联合类型
 */
export type P2PSignal =
  | ChatMsgSignal
  | SyncHistorySignal
  | ShareTreeSignal
  | ReqFileSignal
  | FileChunkSignal
  | FileAckSignal

/**
 * 纯 JSON 序列化的控制面信令联合类型（不含二进制 FILE_CHUNK）
 */
export type JsonP2PSignal = Exclude<P2PSignal, FileChunkSignal>

// ---------------------------------------------------------------------------
// 6. 房间连接状态类型
// ---------------------------------------------------------------------------

export type RoomConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error'

export interface RoomConnectionState {
  status: RoomConnectionStatus
  roomId: string | null
  groupName: string | null
  selfPeerId: string | null
  connectedRelays: number
  totalRelays: number
  peerCount: number
  lastError: string | null
}
