import {
  defaultRelayUrls,
  getRelaySockets,
  joinRoom,
  type MessageAction,
  type PeerInfo,
  type Room,
  type RoomError,
  type TurnServerConfig,
  type Unsubscribe,
} from 'trystero'
import {
  ACTION_NAMESPACE,
  MAX_CACHED_HISTORY_MESSAGES,
  ROOM_HISTORY_STORAGE_PREFIX,
  ROOM_NAMESPACE_SALT,
  SIGNAL_TYPE,
  TRYSTERO_APP_ID,
  type ChatMessage,
  type ChatMessageKind,
  type ChatMsgSignal,
  type FileAckSignal,
  type LocalIdentity,
  type PeerIdentity,
  type ReqFileSignal,
  type RoomConnectionState,
  type ShareTreeManifest,
  type ShareTreeSignal,
  type SignedPeerIdentity,
  type SyncHistorySignal,
} from '../types/protocol.ts'
import {
  deriveIdentityId,
  getOrCreateLocalIdentity,
  isValidPublicKeyJwk,
  signPayload,
  verifyPayload,
} from './identity.ts'

const PEER_IDENTITY_SIGN_DOMAIN = 'peer-drop:peer-identity:v1' as const
const CHAT_MESSAGE_SIGN_DOMAIN = 'peer-drop:chat-message:v1' as const
const DEFAULT_RELAY_REDUNDANCY = 6
const RELAY_POLL_INTERVAL_MS = 1000
const MAX_CHAT_CONTENT_LENGTH = 20_000
const MAX_HISTORY_RESPONSE_BATCH = MAX_CACHED_HISTORY_MESSAGES * 2

const textEncoder = new TextEncoder()

export interface DerivedRoomCredentials {
  /** SHA-256 派生的十六进制房间 ID（公开信令主题，不暴露明文小组名） */
  roomId: string
  /** 域分离派生的 WebRTC 信令加密口令（传给 Trystero password） */
  roomPassword: string
  /** 规范化后的小组名称 */
  normalizedGroupName: string
}

export interface JoinRoomOptions {
  /** 指定使用的本地身份；未传入时自动调用 getOrCreateLocalIdentity() */
  identity?: LocalIdentity
  /** 可选自定义 Nostr Relay URL 列表 */
  relayUrls?: string[]
  /** 可选同时连接的 Relay 冗余数量（默认 6） */
  relayRedundancy?: number
  /** 可选自定义 WebRTC RTCConfiguration（如覆盖默认 STUN/ICE 服务器） */
  rtcConfig?: RTCConfiguration
  /** 可选追加的自定义 STUN/TURN 节点配置 */
  turnConfig?: TurnServerConfig[]
}

export interface SendChatMessageOptions {
  kind?: ChatMessageKind
  shareTreeId?: string
}

type ConnectionListener = (state: RoomConnectionState) => void
type PeersListener = (peers: PeerIdentity[]) => void
type MessagesListener = (messages: ChatMessage[]) => void
type RoomErrorListener = (error: RoomError) => void
type PeerLifecycleListener = (peerId: string) => void
type ShareTreeListener = (manifest: ShareTreeManifest, peerId: string) => void
type ReqFileListener = (signal: ReqFileSignal, peerId: string) => void
type FileAckListener = (signal: FileAckSignal, peerId: string) => void

export type { RoomConnectionState, RoomError, Unsubscribe }

function assertWebCrypto(): SubtleCrypto {
  if (typeof globalThis.crypto === 'undefined' || !globalThis.crypto.subtle) {
    throw new Error(
      '当前浏览器环境不支持 Web Crypto API（crypto.subtle）。请确保在 HTTPS 或 http://localhost 安全上下文中打开应用。',
    )
  }
  return globalThis.crypto.subtle
}

function encodeUtf8(input: string): Uint8Array<ArrayBuffer> {
  const encoded = textEncoder.encode(input)
  const copy = new Uint8Array(encoded.byteLength)
  copy.set(encoded)
  return copy
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0')
  }
  return hex
}

async function sha256Hex(input: string): Promise<string> {
  const subtle = assertWebCrypto()
  const digest = await subtle.digest('SHA-256', encodeUtf8(input))
  return bytesToHex(new Uint8Array(digest))
}

function generateMessageId(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  return bytesToHex(bytes)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isChatMessageKind(value: unknown): value is ChatMessageKind {
  return value === 'text' || value === 'share' || value === 'system'
}

function sanitizeDisplayNickname(raw: string, fallbackId: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    return `成员-${fallbackId.slice(0, 4).toUpperCase()}`
  }
  return trimmed.slice(0, 32)
}

function sanitizeDisplayAvatarColor(raw: string): string {
  const trimmed = raw.trim()
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed : '#059669'
}

function createIdleConnectionState(): RoomConnectionState {
  return {
    status: 'idle',
    roomId: null,
    groupName: null,
    selfPeerId: null,
    connectedRelays: 0,
    totalRelays: 0,
    peerCount: 0,
    lastError: null,
  }
}

/**
 * 确定性消息排序：按 (timestamp, id) 升序排列，保证各端历史合并顺序完全一致
 */
export function compareChatMessages(a: ChatMessage, b: ChatMessage): number {
  if (a.timestamp !== b.timestamp) {
    return a.timestamp - b.timestamp
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * 通过“小组名 + 密码”的 SHA-256 哈希派生房间 ID 与信令加密口令
 */
export async function deriveRoomCredentials(
  groupName: string,
  password: string,
): Promise<DerivedRoomCredentials> {
  const normalizedGroupName = groupName.trim()
  if (!normalizedGroupName) {
    throw new Error('请输入小组名称')
  }
  if (!password || password.trim().length === 0) {
    throw new Error('请输入小组密码')
  }

  const [roomId, roomPassword] = await Promise.all([
    sha256Hex(`${ROOM_NAMESPACE_SALT}:${normalizedGroupName}:${password}`),
    sha256Hex(`${ROOM_NAMESPACE_SALT}:secret:${normalizedGroupName}:${password}`),
  ])

  return {
    roomId,
    roomPassword,
    normalizedGroupName,
  }
}

/**
 * 仅派生房间 ID（SHA-256 十六进制字符串）
 */
export async function deriveRoomId(groupName: string, password: string): Promise<string> {
  const { roomId } = await deriveRoomCredentials(groupName, password)
  return roomId
}

function buildPeerIdentitySignable(
  roomId: string,
  payload: Omit<SignedPeerIdentity, 'signature'>,
): Record<string, unknown> {
  return {
    domain: PEER_IDENTITY_SIGN_DOMAIN,
    roomId,
    id: payload.id,
    peerId: payload.peerId,
    nickname: payload.nickname,
    avatarColor: payload.avatarColor,
    publicKeyJwk: {
      kty: payload.publicKeyJwk.kty,
      crv: payload.publicKeyJwk.crv,
      x: payload.publicKeyJwk.x,
      y: payload.publicKeyJwk.y,
    },
    joinedAt: payload.joinedAt,
    timestamp: payload.timestamp,
  }
}

function buildChatMessageSignable(
  message: Omit<ChatMessage, 'signature'>,
): Record<string, unknown> {
  return {
    domain: CHAT_MESSAGE_SIGN_DOMAIN,
    id: message.id,
    roomId: message.roomId,
    senderId: message.senderId,
    senderName: message.senderName,
    senderAvatarColor: message.senderAvatarColor,
    senderPublicKeyJwk: {
      kty: message.senderPublicKeyJwk.kty,
      crv: message.senderPublicKeyJwk.crv,
      x: message.senderPublicKeyJwk.x,
      y: message.senderPublicKeyJwk.y,
    },
    kind: message.kind,
    content: message.content,
    shareTreeId: message.shareTreeId,
    timestamp: message.timestamp,
  }
}

/**
 * 校验单条群聊消息的结构、roomId、公钥指纹一致性与 ECDSA 数字签名
 */
export async function verifyChatMessage(
  candidate: unknown,
  expectedRoomId?: string,
): Promise<ChatMessage | null> {
  if (!isRecord(candidate)) return null

  const {
    id,
    roomId,
    senderId,
    senderName,
    senderAvatarColor,
    senderPublicKeyJwk,
    kind,
    content,
    shareTreeId,
    timestamp,
    signature,
  } = candidate

  if (
    !isNonEmptyString(id) ||
    !isNonEmptyString(roomId) ||
    !isNonEmptyString(senderId) ||
    typeof senderName !== 'string' ||
    typeof senderAvatarColor !== 'string' ||
    !isValidPublicKeyJwk(senderPublicKeyJwk) ||
    !isChatMessageKind(kind) ||
    typeof content !== 'string' ||
    content.length > MAX_CHAT_CONTENT_LENGTH ||
    (shareTreeId !== undefined && !isNonEmptyString(shareTreeId)) ||
    typeof timestamp !== 'number' ||
    !Number.isFinite(timestamp) ||
    timestamp <= 0 ||
    !isNonEmptyString(signature)
  ) {
    return null
  }

  if (expectedRoomId !== undefined && roomId !== expectedRoomId) {
    return null
  }

  const normalizedPub = {
    kty: senderPublicKeyJwk.kty,
    crv: senderPublicKeyJwk.crv,
    x: senderPublicKeyJwk.x,
    y: senderPublicKeyJwk.y,
  }

  const derivedId = await deriveIdentityId(normalizedPub)
  if (derivedId !== senderId) {
    return null
  }

  const unsigned: Omit<ChatMessage, 'signature'> = {
    id,
    roomId,
    senderId,
    senderName,
    senderAvatarColor,
    senderPublicKeyJwk: normalizedPub,
    kind,
    content,
    ...(shareTreeId !== undefined ? { shareTreeId } : {}),
    timestamp,
  }

  const valid = await verifyPayload(
    normalizedPub,
    buildChatMessageSignable(unsigned),
    signature,
  )
  if (!valid) {
    return null
  }

  return {
    ...unsigned,
    signature,
  }
}

async function verifySignedPeerIdentity(
  candidate: unknown,
  expectedRoomId: string,
  expectedPeerId: string,
): Promise<PeerIdentity | null> {
  if (!isRecord(candidate)) return null

  const {
    id,
    peerId,
    nickname,
    avatarColor,
    publicKeyJwk,
    joinedAt,
    timestamp,
    signature,
  } = candidate

  if (
    !isNonEmptyString(id) ||
    peerId !== expectedPeerId ||
    typeof nickname !== 'string' ||
    typeof avatarColor !== 'string' ||
    !isValidPublicKeyJwk(publicKeyJwk) ||
    typeof joinedAt !== 'number' ||
    !Number.isFinite(joinedAt) ||
    joinedAt <= 0 ||
    typeof timestamp !== 'number' ||
    !Number.isFinite(timestamp) ||
    timestamp <= 0 ||
    !isNonEmptyString(signature)
  ) {
    return null
  }

  const normalizedPub = {
    kty: publicKeyJwk.kty,
    crv: publicKeyJwk.crv,
    x: publicKeyJwk.x,
    y: publicKeyJwk.y,
  }

  const derivedId = await deriveIdentityId(normalizedPub)
  if (derivedId !== id) {
    return null
  }

  const valid = await verifyPayload(
    normalizedPub,
    buildPeerIdentitySignable(expectedRoomId, {
      id,
      peerId,
      nickname,
      avatarColor,
      publicKeyJwk: normalizedPub,
      joinedAt,
      timestamp,
    }),
    signature,
  )
  if (!valid) {
    return null
  }

  return {
    id,
    peerId,
    nickname: sanitizeDisplayNickname(nickname, id),
    avatarColor: sanitizeDisplayAvatarColor(avatarColor),
    publicKeyJwk: normalizedPub,
    online: true,
    joinedAt,
  }
}

function getRoomHistoryStorageKey(roomId: string): string {
  return `${ROOM_HISTORY_STORAGE_PREFIX}${roomId}`
}

/**
 * 从 localStorage 读取并逐条验签指定房间的本地历史消息缓存
 */
export async function loadRoomHistory(roomId: string): Promise<ChatMessage[]> {
  try {
    const raw = localStorage.getItem(getRoomHistoryStorageKey(roomId))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []

    const verified = await Promise.all(
      parsed.slice(-MAX_HISTORY_RESPONSE_BATCH).map((item) => verifyChatMessage(item, roomId)),
    )

    const dedup = new Map<string, ChatMessage>()
    for (const msg of verified) {
      if (msg && !dedup.has(msg.id)) {
        dedup.set(msg.id, msg)
      }
    }

    const sorted = Array.from(dedup.values()).sort(compareChatMessages)
    return sorted.slice(-MAX_CACHED_HISTORY_MESSAGES)
  } catch {
    return []
  }
}

function persistRoomHistory(roomId: string, messages: ChatMessage[]): void {
  try {
    const trimmed = messages.slice(-MAX_CACHED_HISTORY_MESSAGES)
    localStorage.setItem(getRoomHistoryStorageKey(roomId), JSON.stringify(trimmed))
  } catch {
    // localStorage 不可用或配额不足时静默降级为纯内存缓存
  }
}

/**
 * 清除指定房间在 localStorage 中的历史消息缓存
 */
export function clearRoomHistoryStorage(roomId: string): void {
  try {
    localStorage.removeItem(getRoomHistoryStorageKey(roomId))
  } catch {
    // ignore storage errors
  }
}

export function getDefaultNostrRelayUrls(): readonly string[] {
  return defaultRelayUrls
}

/**
 * 基于 Trystero (Nostr 策略) 的去中心化 P2P 群组房间服务
 */
export class P2PRoomService {
  private room: Room | null = null
  private sessionToken = 0
  private localIdentity: LocalIdentity | null = null
  private joinedAt = 0
  private selfPeerIdPromise: Promise<string> | null = null
  private relayEarlyTimer: ReturnType<typeof setTimeout> | null = null
  private relayPollTimer: ReturnType<typeof setInterval> | null = null
  private roomCleanups: Unsubscribe[] = []

  private identityAction: MessageAction<SignedPeerIdentity> | null = null
  private chatAction: MessageAction<ChatMsgSignal> | null = null
  private syncHistoryAction: MessageAction<SyncHistorySignal> | null = null
  private shareTreeAction: MessageAction<ShareTreeSignal> | null = null
  private reqFileAction: MessageAction<ReqFileSignal> | null = null
  private fileAckAction: MessageAction<FileAckSignal> | null = null

  private connectionState: RoomConnectionState = createIdleConnectionState()
  private connectedPeerIds = new Set<string>()
  private peersByPeerId = new Map<string, PeerIdentity>()
  private messagesById = new Map<string, ChatMessage>()
  private sortedMessages: ChatMessage[] = []

  private connectionListeners = new Set<ConnectionListener>()
  private peersListeners = new Set<PeersListener>()
  private messagesListeners = new Set<MessagesListener>()
  private errorListeners = new Set<RoomErrorListener>()
  private peerJoinListeners = new Set<PeerLifecycleListener>()
  private peerLeaveListeners = new Set<PeerLifecycleListener>()
  private shareTreeListeners = new Set<ShareTreeListener>()
  private reqFileListeners = new Set<ReqFileListener>()
  private fileAckListeners = new Set<FileAckListener>()

  /**
   * 加入（或切换至）由“小组名 + 密码”派生的 P2P 群组房间
   */
  async join(
    groupName: string,
    password: string,
    options?: JoinRoomOptions,
  ): Promise<RoomConnectionState> {
    await this.leave()

    const token = ++this.sessionToken
    const [identity, credentials] = await Promise.all([
      options?.identity ? Promise.resolve(options.identity) : getOrCreateLocalIdentity(),
      deriveRoomCredentials(groupName, password),
    ])

    if (token !== this.sessionToken) {
      return this.getConnectionState()
    }

    this.localIdentity = identity
    this.joinedAt = Date.now()
    this.connectedPeerIds.clear()
    this.peersByPeerId.clear()
    this.messagesById.clear()
    this.sortedMessages = []

    this.updateConnectionState({
      status: 'connecting',
      roomId: credentials.roomId,
      groupName: credentials.normalizedGroupName,
      selfPeerId: null,
      connectedRelays: 0,
      totalRelays: 0,
      peerCount: 0,
      lastError: null,
    })

    // 1. 先加载本地已缓存并验签通过的近期群聊历史，确保离线/重连立即可见
    const cachedHistory = await loadRoomHistory(credentials.roomId)
    if (token !== this.sessionToken) {
      return this.getConnectionState()
    }
    this.mergeVerifiedMessages(credentials.roomId, cachedHistory, false)

    // 2. 使用派生 roomId 与派生口令加入 Trystero Nostr 房间
    const relayConfig = options?.relayUrls?.length
      ? {
          urls: options.relayUrls,
          ...(options.relayRedundancy !== undefined
            ? { redundancy: options.relayRedundancy }
            : {}),
          warnOnRelayFailure: false,
        }
      : {
          redundancy: options?.relayRedundancy ?? DEFAULT_RELAY_REDUNDANCY,
          warnOnRelayFailure: false,
        }

    const room = joinRoom(
      {
        appId: TRYSTERO_APP_ID,
        password: credentials.roomPassword,
        identity: 'none',
        relayConfig,
        ...(options?.rtcConfig ? { rtcConfig: options.rtcConfig } : {}),
        ...(options?.turnConfig?.length ? { turnConfig: options.turnConfig } : {}),
      },
      credentials.roomId,
    )
    this.room = room

    // 3. 在监听 peer 事件前完成全部 Action 通道注册，避免早到消息丢失
    this.identityAction = room.makeAction<SignedPeerIdentity>(ACTION_NAMESPACE.PEER_IDENTITY)
    this.chatAction = room.makeAction<ChatMsgSignal>(ACTION_NAMESPACE.CHAT_MSG)
    this.syncHistoryAction = room.makeAction<SyncHistorySignal>(ACTION_NAMESPACE.SYNC_HISTORY)
    this.shareTreeAction = room.makeAction<ShareTreeSignal>(ACTION_NAMESPACE.SHARE_TREE)
    this.reqFileAction = room.makeAction<ReqFileSignal>(ACTION_NAMESPACE.REQ_FILE)
    this.fileAckAction = room.makeAction<FileAckSignal>(ACTION_NAMESPACE.FILE_ACK)

    this.roomCleanups = [
      this.identityAction.onMessage((data, ctx) => {
        void this.handleIncomingPeerIdentity(token, credentials.roomId, data, ctx.peerId)
      }),
      this.chatAction.onMessage((signal, ctx) => {
        void this.handleIncomingChatSignal(token, credentials.roomId, signal, ctx.peerId)
      }),
      this.syncHistoryAction.onMessage((signal, ctx) => {
        void this.handleIncomingSyncHistorySignal(token, credentials.roomId, signal, ctx.peerId)
      }),
      this.shareTreeAction.onMessage((signal, ctx) => {
        if (token !== this.sessionToken) return
        if (!isRecord(signal) || signal.type !== SIGNAL_TYPE.SHARE_TREE || !isRecord(signal.manifest)) {
          return
        }
        const manifest = signal.manifest as unknown as ShareTreeManifest
        for (const listener of this.shareTreeListeners) {
          try {
            listener(manifest, ctx.peerId)
          } catch (err) {
            console.error('[p2pRoom] shareTree listener error:', err)
          }
        }
      }),
      this.reqFileAction.onMessage((signal, ctx) => {
        if (token !== this.sessionToken) return
        if (!isRecord(signal) || signal.type !== SIGNAL_TYPE.REQ_FILE) return
        const reqSignal = signal as unknown as ReqFileSignal
        for (const listener of this.reqFileListeners) {
          try {
            listener(reqSignal, ctx.peerId)
          } catch (err) {
            console.error('[p2pRoom] reqFile listener error:', err)
          }
        }
      }),
      this.fileAckAction.onMessage((signal, ctx) => {
        if (token !== this.sessionToken) return
        if (!isRecord(signal) || signal.type !== SIGNAL_TYPE.FILE_ACK) return
        const ackSignal = signal as unknown as FileAckSignal
        for (const listener of this.fileAckListeners) {
          try {
            listener(ackSignal, ctx.peerId)
          } catch (err) {
            console.error('[p2pRoom] fileAck listener error:', err)
          }
        }
      }),
      room.onPeerJoin(({ peerId }) => {
        if (token !== this.sessionToken) return
        this.handlePeerJoined(token, peerId)
      }),
      room.onPeerLeave(({ peerId }) => {
        if (token !== this.sessionToken) return
        this.handlePeerLeft(token, peerId)
      }),
      room.onError((roomError) => {
        if (token !== this.sessionToken) return
        this.handleRoomError(roomError)
      }),
    ]

    // 4. 解析自身 Trystero peerId 并开始监控 Nostr Relay 连通性
    this.selfPeerIdPromise = room
      .getSelf()
      .then((selfInfo) => {
        if (token === this.sessionToken) {
          this.updateConnectionState({ selfPeerId: selfInfo.peerId })
          this.emitPeersChanged()
        }
        return selfInfo.peerId
      })
      .catch((err) => {
        if (token === this.sessionToken) {
          const message = err instanceof Error ? err.message : String(err)
          this.updateConnectionState({
            status: 'error',
            lastError: `房间初始化失败：${message}`,
          })
        }
        throw err
      })

    this.startRelayStatusPolling(token)

    try {
      await room.ready
      await this.selfPeerIdPromise
    } catch (err) {
      if (token === this.sessionToken) {
        const message = err instanceof Error ? err.message : String(err)
        this.updateConnectionState({
          status: 'error',
          lastError: `加入房间失败：${message}`,
        })
      }
      throw err
    }

    if (token === this.sessionToken) {
      this.refreshRelayMetrics()
    }

    return this.getConnectionState()
  }

  /**
   * 离开当前房间并清理全部 WebRTC / 定时器 / 监听资源
   */
  async leave(): Promise<void> {
    this.sessionToken += 1
    this.stopRelayStatusPolling()

    for (const cleanup of this.roomCleanups) {
      try {
        cleanup()
      } catch {
        // ignore cleanup error
      }
    }
    this.roomCleanups = []

    const activeRoom = this.room
    this.room = null
    this.selfPeerIdPromise = null
    this.identityAction = null
    this.chatAction = null
    this.syncHistoryAction = null
    this.shareTreeAction = null
    this.reqFileAction = null
    this.fileAckAction = null

    this.connectedPeerIds.clear()
    this.peersByPeerId.clear()
    this.messagesById.clear()
    this.sortedMessages = []
    this.joinedAt = 0

    this.connectionState = createIdleConnectionState()
    this.emitConnectionStateChanged()
    this.emitPeersChanged()
    this.emitMessagesChanged()

    if (activeRoom) {
      try {
        await activeRoom.leave()
      } catch {
        // ignore leave error
      }
    }
  }

  /**
   * 当本地用户修改昵称、头像色或导入/重建密钥后，同步更新房间内身份并向在线成员重新广播
   */
  async updateLocalIdentity(identity: LocalIdentity): Promise<void> {
    this.localIdentity = identity
    this.emitPeersChanged()

    if (!this.room || !this.connectionState.roomId) {
      return
    }

    const token = this.sessionToken
    await this.announceSelfIdentity(token)
  }

  /**
   * 广播一条经 ECDSA 签名的群聊消息，并同步写入本地房间历史缓存
   */
  async sendChatMessage(
    content: string,
    options?: SendChatMessageOptions,
  ): Promise<ChatMessage> {
    const roomId = this.connectionState.roomId
    if (!this.room || !this.chatAction || !roomId) {
      throw new Error('尚未加入小组房间，无法发送消息')
    }

    const kind: ChatMessageKind = options?.kind ?? 'text'
    const normalizedContent = kind === 'text' ? content.trim() : content
    if (!normalizedContent) {
      throw new Error('消息内容不能为空')
    }
    if (normalizedContent.length > MAX_CHAT_CONTENT_LENGTH) {
      throw new Error(`消息长度不能超过 ${MAX_CHAT_CONTENT_LENGTH} 个字符`)
    }

    const identity = this.localIdentity ?? (await getOrCreateLocalIdentity())
    this.localIdentity = identity

    const normalizedPub = {
      kty: identity.publicKeyJwk.kty,
      crv: identity.publicKeyJwk.crv,
      x: identity.publicKeyJwk.x,
      y: identity.publicKeyJwk.y,
    }

    const unsigned: Omit<ChatMessage, 'signature'> = {
      id: generateMessageId(),
      roomId,
      senderId: identity.id,
      senderName: identity.nickname,
      senderAvatarColor: identity.avatarColor,
      senderPublicKeyJwk: normalizedPub,
      kind,
      content: normalizedContent,
      ...(options?.shareTreeId ? { shareTreeId: options.shareTreeId } : {}),
      timestamp: Date.now(),
    }

    const signature = await signPayload(
      buildChatMessageSignable(unsigned),
      identity.privateKeyJwk,
    )

    const signedMessage: ChatMessage = {
      ...unsigned,
      signature,
    }

    // 先写入本地历史并刷新 UI，即使当前无其他在线成员，后续有成员加入时也可自动同步出去
    this.mergeVerifiedMessages(roomId, [signedMessage], true)

    const signal: ChatMsgSignal = {
      type: SIGNAL_TYPE.CHAT_MSG,
      message: signedMessage,
    }

    try {
      await this.chatAction.send(signal)
    } catch (err) {
      console.warn('[p2pRoom] 广播群聊消息时部分节点发送失败:', err)
    }

    return signedMessage
  }

  /**
   * 主动向指定节点（或全体在线节点）发起增量历史消息同步请求
   */
  async requestHistorySync(targetPeerId?: string): Promise<void> {
    if (!this.room || !this.syncHistoryAction) return

    const knownMessageIds = this.sortedMessages
      .slice(-MAX_CACHED_HISTORY_MESSAGES)
      .map((msg) => msg.id)

    const signal: SyncHistorySignal = {
      type: SIGNAL_TYPE.SYNC_HISTORY,
      payload: {
        mode: 'request',
        knownMessageIds,
        limit: MAX_CACHED_HISTORY_MESSAGES,
      },
    }

    try {
      await this.syncHistoryAction.send(
        signal,
        targetPeerId ? { target: targetPeerId } : undefined,
      )
    } catch (err) {
      console.warn('[p2pRoom] 历史消息同步请求发送失败:', err)
    }
  }

  /**
   * 广播共享文件/文件夹目录树清单（供 fileTransfer.ts 调用）
   */
  async broadcastShareTree(
    manifest: ShareTreeManifest,
    targetPeerId?: string,
  ): Promise<void> {
    if (!this.room || !this.shareTreeAction) {
      throw new Error('尚未加入小组房间，无法广播共享目录')
    }
    const signal: ShareTreeSignal = {
      type: SIGNAL_TYPE.SHARE_TREE,
      manifest,
    }
    await this.shareTreeAction.send(
      signal,
      targetPeerId ? { target: targetPeerId } : undefined,
    )
  }

  /**
   * 向目标分享节点发送文件拉取/取消指令（供 fileTransfer.ts 调用）
   */
  async sendFileRequest(
    payload: Omit<ReqFileSignal, 'type'>,
    targetPeerId: string,
  ): Promise<void> {
    if (!this.room || !this.reqFileAction) {
      throw new Error('尚未加入小组房间，无法发送文件请求')
    }
    const signal: ReqFileSignal = {
      type: SIGNAL_TYPE.REQ_FILE,
      ...payload,
    }
    await this.reqFileAction.send(signal, { target: targetPeerId })
  }

  /**
   * 向目标节点发送文件流控与传输状态确认（供 fileTransfer.ts 调用）
   */
  async sendFileAck(
    payload: Omit<FileAckSignal, 'type'>,
    targetPeerId: string,
  ): Promise<void> {
    if (!this.room || !this.fileAckAction) {
      throw new Error('尚未加入小组房间，无法发送传输确认')
    }
    const signal: FileAckSignal = {
      type: SIGNAL_TYPE.FILE_ACK,
      ...payload,
    }
    await this.fileAckAction.send(signal, { target: targetPeerId })
  }

  /**
   * 清空当前房间的内存及 localStorage 历史缓存（便于联调或重置）
   */
  clearCurrentRoomHistory(): void {
    const roomId = this.connectionState.roomId
    this.messagesById.clear()
    this.sortedMessages = []
    if (roomId) {
      clearRoomHistoryStorage(roomId)
    }
    this.emitMessagesChanged()
  }

  // -------------------------------------------------------------------------
  // 只读状态访问器（供 UI 与 fileTransfer.ts 使用）
  // -------------------------------------------------------------------------

  getConnectionState(): RoomConnectionState {
    return { ...this.connectionState }
  }

  /**
   * 获取当前在线且已通过 ECDSA 身份验签的远端成员列表
   */
  getPeers(): PeerIdentity[] {
    return Array.from(this.peersByPeerId.values()).sort((a, b) => {
      if (a.joinedAt !== b.joinedAt) return a.joinedAt - b.joinedAt
      return a.peerId < b.peerId ? -1 : a.peerId > b.peerId ? 1 : 0
    })
  }

  /**
   * 获取本地用户作为房间成员的公开身份视图（未加入房间时返回 null）
   */
  getSelfMember(): PeerIdentity | null {
    if (!this.room || !this.localIdentity || !this.connectionState.selfPeerId) {
      return null
    }
    return {
      id: this.localIdentity.id,
      peerId: this.connectionState.selfPeerId,
      nickname: this.localIdentity.nickname,
      avatarColor: this.localIdentity.avatarColor,
      publicKeyJwk: {
        kty: this.localIdentity.publicKeyJwk.kty,
        crv: this.localIdentity.publicKeyJwk.crv,
        x: this.localIdentity.publicKeyJwk.x,
        y: this.localIdentity.publicKeyJwk.y,
      },
      online: true,
      joinedAt: this.joinedAt || this.localIdentity.createdAt,
    }
  }

  getPeerByPeerId(peerId: string): PeerIdentity | undefined {
    return this.peersByPeerId.get(peerId)
  }

  getPeerByUserId(userId: string): PeerIdentity | undefined {
    for (const peer of this.peersByPeerId.values()) {
      if (peer.id === userId) {
        return peer
      }
    }
    return undefined
  }

  /**
   * 获取目标节点的底层 RTCPeerConnection 只读引用（供 fileTransfer.ts 创建大文件 DataChannel）
   */
  getPeerConnection(peerId: string): RTCPeerConnection | null {
    return this.room?.getPeers()[peerId]?.connection ?? null
  }

  /**
   * 获取 Trystero 底层全部已连接节点信息映射
   */
  getRawPeers(): Record<string, PeerInfo> {
    return this.room ? this.room.getPeers() : {}
  }

  /**
   * 获取当前房间按 (timestamp, id) 排好序的全部已验签消息列表
   */
  getMessages(): ChatMessage[] {
    return [...this.sortedMessages]
  }

  // -------------------------------------------------------------------------
  // 事件订阅接口
  // -------------------------------------------------------------------------

  onConnectionStateChange(listener: ConnectionListener): Unsubscribe {
    this.connectionListeners.add(listener)
    return () => {
      this.connectionListeners.delete(listener)
    }
  }

  onPeersChange(listener: PeersListener): Unsubscribe {
    this.peersListeners.add(listener)
    return () => {
      this.peersListeners.delete(listener)
    }
  }

  onMessagesChange(listener: MessagesListener): Unsubscribe {
    this.messagesListeners.add(listener)
    return () => {
      this.messagesListeners.delete(listener)
    }
  }

  onRoomError(listener: RoomErrorListener): Unsubscribe {
    this.errorListeners.add(listener)
    return () => {
      this.errorListeners.delete(listener)
    }
  }

  onPeerJoin(listener: PeerLifecycleListener): Unsubscribe {
    this.peerJoinListeners.add(listener)
    return () => {
      this.peerJoinListeners.delete(listener)
    }
  }

  onPeerLeave(listener: PeerLifecycleListener): Unsubscribe {
    this.peerLeaveListeners.add(listener)
    return () => {
      this.peerLeaveListeners.delete(listener)
    }
  }

  onShareTree(listener: ShareTreeListener): Unsubscribe {
    this.shareTreeListeners.add(listener)
    return () => {
      this.shareTreeListeners.delete(listener)
    }
  }

  onReqFile(listener: ReqFileListener): Unsubscribe {
    this.reqFileListeners.add(listener)
    return () => {
      this.reqFileListeners.delete(listener)
    }
  }

  onFileAck(listener: FileAckListener): Unsubscribe {
    this.fileAckListeners.add(listener)
    return () => {
      this.fileAckListeners.delete(listener)
    }
  }

  // -------------------------------------------------------------------------
  // 内部协议处理逻辑
  // -------------------------------------------------------------------------

  private handlePeerJoined(token: number, peerId: string): void {
    this.connectedPeerIds.add(peerId)
    this.updateConnectionState({
      peerCount: this.connectedPeerIds.size,
      status: 'connected',
      lastError: null,
    })

    for (const listener of this.peerJoinListeners) {
      try {
        listener(peerId)
      } catch (err) {
        console.error('[p2pRoom] peerJoin listener error:', err)
      }
    }

    // 1. 互换带 ECDSA 签名的公开身份声明
    void this.announceSelfIdentity(token, peerId)

    // 2. 与新连入节点执行双向增量历史消息同步
    void this.requestHistorySync(peerId)
  }

  private handlePeerLeft(_token: number, peerId: string): void {
    this.connectedPeerIds.delete(peerId)
    const removed = this.peersByPeerId.delete(peerId)

    this.refreshRelayMetrics()
    if (removed) {
      this.emitPeersChanged()
    }

    for (const listener of this.peerLeaveListeners) {
      try {
        listener(peerId)
      } catch (err) {
        console.error('[p2pRoom] peerLeave listener error:', err)
      }
    }
  }

  private handleRoomError(roomError: RoomError): void {
    for (const listener of this.errorListeners) {
      try {
        listener(roomError)
      } catch (err) {
        console.error('[p2pRoom] roomError listener error:', err)
      }
    }

    const fatalErrorCodes = new Set<RoomError['code']>(['relay-failed', 'identity-failed'])
    const isOffline =
      this.connectionState.connectedRelays === 0 && this.connectedPeerIds.size === 0

    if (fatalErrorCodes.has(roomError.code) && isOffline) {
      this.updateConnectionState({
        status: 'error',
        lastError: roomError.message,
      })
    } else if (roomError.code === 'decrypt-failed') {
      this.updateConnectionState({
        lastError: '收到加密口令不匹配的房间信令（可能存在同名不同密码小组）',
      })
    } else if (roomError.code === 'peer-connect-failed') {
      this.updateConnectionState({
        lastError: `与节点 ${roomError.peerId.slice(0, 8)} 建立 WebRTC 直连失败，正在等待重连`,
      })
    }
  }

  private async announceSelfIdentity(token: number, targetPeerId?: string): Promise<void> {
    if (token !== this.sessionToken || !this.room || !this.identityAction) return
    const roomId = this.connectionState.roomId
    if (!roomId || !this.localIdentity || !this.selfPeerIdPromise) return

    let selfPeerId: string
    try {
      selfPeerId = await this.selfPeerIdPromise
    } catch {
      return
    }

    if (token !== this.sessionToken || !this.identityAction || !this.localIdentity) return

    const identity = this.localIdentity
    const unsigned: Omit<SignedPeerIdentity, 'signature'> = {
      id: identity.id,
      peerId: selfPeerId,
      nickname: identity.nickname,
      avatarColor: identity.avatarColor,
      publicKeyJwk: {
        kty: identity.publicKeyJwk.kty,
        crv: identity.publicKeyJwk.crv,
        x: identity.publicKeyJwk.x,
        y: identity.publicKeyJwk.y,
      },
      joinedAt: this.joinedAt || Date.now(),
      timestamp: Date.now(),
    }

    const signature = await signPayload(
      buildPeerIdentitySignable(roomId, unsigned),
      identity.privateKeyJwk,
    )

    if (token !== this.sessionToken || !this.identityAction) return

    const signedIdentity: SignedPeerIdentity = {
      ...unsigned,
      signature,
    }

    try {
      await this.identityAction.send(
        signedIdentity,
        targetPeerId ? { target: targetPeerId } : undefined,
      )
    } catch (err) {
      console.warn('[p2pRoom] 发送身份声明失败:', err)
    }
  }

  private async handleIncomingPeerIdentity(
    token: number,
    expectedRoomId: string,
    data: SignedPeerIdentity,
    fromPeerId: string,
  ): Promise<void> {
    if (token !== this.sessionToken) return

    const verifiedPeer = await verifySignedPeerIdentity(data, expectedRoomId, fromPeerId)
    if (token !== this.sessionToken) return

    if (!verifiedPeer) {
      console.warn(`[p2pRoom] 拒绝无效或伪造的身份声明，来源 peerId=${fromPeerId}`)
      return
    }

    if (!this.connectedPeerIds.has(fromPeerId)) {
      if (!this.room?.getPeers()[fromPeerId]) {
        return
      }
      this.connectedPeerIds.add(fromPeerId)
      this.refreshRelayMetrics()
    }

    this.peersByPeerId.set(fromPeerId, verifiedPeer)
    this.emitPeersChanged()
  }

  private async handleIncomingChatSignal(
    token: number,
    expectedRoomId: string,
    signal: ChatMsgSignal,
    fromPeerId: string,
  ): Promise<void> {
    if (token !== this.sessionToken) return
    if (!isRecord(signal) || signal.type !== SIGNAL_TYPE.CHAT_MSG) return

    const verified = await verifyChatMessage(signal.message, expectedRoomId)
    if (token !== this.sessionToken) return

    if (!verified) {
      console.warn(`[p2pRoom] 丢弃验签失败的群聊消息，来源 peerId=${fromPeerId}`)
      return
    }

    this.mergeVerifiedMessages(expectedRoomId, [verified], true)
  }

  private async handleIncomingSyncHistorySignal(
    token: number,
    expectedRoomId: string,
    signal: SyncHistorySignal,
    fromPeerId: string,
  ): Promise<void> {
    if (token !== this.sessionToken || !this.syncHistoryAction) return
    if (!isRecord(signal) || signal.type !== SIGNAL_TYPE.SYNC_HISTORY || !isRecord(signal.payload)) {
      return
    }

    const payload = signal.payload

    if (payload.mode === 'request') {
      const knownIds = new Set<string>(
        Array.isArray(payload.knownMessageIds)
          ? payload.knownMessageIds.filter((item): item is string => typeof item === 'string')
          : [],
      )
      const sinceTimestamp =
        typeof payload.sinceTimestamp === 'number' && Number.isFinite(payload.sinceTimestamp)
          ? payload.sinceTimestamp
          : undefined
      const rawLimit =
        typeof payload.limit === 'number' && Number.isFinite(payload.limit)
          ? Math.floor(payload.limit)
          : MAX_CACHED_HISTORY_MESSAGES
      const limit = Math.max(1, Math.min(rawLimit, MAX_CACHED_HISTORY_MESSAGES))

      const missing = this.sortedMessages.filter((msg) => {
        if (knownIds.has(msg.id)) return false
        if (sinceTimestamp !== undefined && msg.timestamp < sinceTimestamp) return false
        return true
      })

      if (missing.length === 0) return

      const toSend = missing.slice(-limit)
      const responseSignal: SyncHistorySignal = {
        type: SIGNAL_TYPE.SYNC_HISTORY,
        payload: {
          mode: 'response',
          messages: toSend,
        },
      }

      try {
        await this.syncHistoryAction.send(responseSignal, { target: fromPeerId })
      } catch (err) {
        console.warn(`[p2pRoom] 向节点 ${fromPeerId} 补发历史消息失败:`, err)
      }
      return
    }

    if (payload.mode === 'response') {
      if (!Array.isArray(payload.messages) || payload.messages.length === 0) return

      const candidates = payload.messages.slice(-MAX_HISTORY_RESPONSE_BATCH)
      const verifiedResults = await Promise.all(
        candidates.map((item) => verifyChatMessage(item, expectedRoomId)),
      )

      if (token !== this.sessionToken) return

      const validMessages = verifiedResults.filter(
        (msg): msg is ChatMessage => msg !== null,
      )
      const invalidCount = candidates.length - validMessages.length
      if (invalidCount > 0) {
        console.warn(
          `[p2pRoom] 历史同步响应中丢弃了 ${invalidCount} 条验签失败消息，来源 peerId=${fromPeerId}`,
        )
      }

      if (validMessages.length > 0) {
        this.mergeVerifiedMessages(expectedRoomId, validMessages, true)
      }
    }
  }

  private mergeVerifiedMessages(
    roomId: string,
    incoming: ChatMessage[],
    persist: boolean,
  ): number {
    let added = 0
    for (const msg of incoming) {
      if (msg.roomId !== roomId) continue
      if (this.messagesById.has(msg.id)) continue
      this.messagesById.set(msg.id, msg)
      added += 1
    }

    if (added === 0 && this.sortedMessages.length > 0) {
      return 0
    }

    const sorted = Array.from(this.messagesById.values()).sort(compareChatMessages)
    const trimmed = sorted.slice(-MAX_CACHED_HISTORY_MESSAGES)

    if (trimmed.length !== sorted.length) {
      this.messagesById.clear()
      for (const msg of trimmed) {
        this.messagesById.set(msg.id, msg)
      }
    }

    this.sortedMessages = trimmed
    if (persist && added > 0) {
      persistRoomHistory(roomId, trimmed)
    }
    if (added > 0 || !persist) {
      this.emitMessagesChanged()
    }
    return added
  }

  private startRelayStatusPolling(token: number): void {
    this.stopRelayStatusPolling()
    this.refreshRelayMetrics()

    this.relayEarlyTimer = setTimeout(() => {
      this.relayEarlyTimer = null
      if (token === this.sessionToken) {
        this.refreshRelayMetrics()
      }
    }, 250)

    this.relayPollTimer = setInterval(() => {
      if (token !== this.sessionToken) {
        this.stopRelayStatusPolling()
        return
      }
      this.refreshRelayMetrics()
    }, RELAY_POLL_INTERVAL_MS)
  }

  private stopRelayStatusPolling(): void {
    if (this.relayEarlyTimer !== null) {
      clearTimeout(this.relayEarlyTimer)
      this.relayEarlyTimer = null
    }
    if (this.relayPollTimer !== null) {
      clearInterval(this.relayPollTimer)
      this.relayPollTimer = null
    }
  }

  private refreshRelayMetrics(): void {
    if (!this.room) return

    const sockets = getRelaySockets()
    const entries = Object.values(sockets)
    const totalRelays = entries.length
    let connectedRelays = 0
    for (const socket of entries) {
      if (socket.readyState === WebSocket.OPEN) {
        connectedRelays += 1
      }
    }

    const peerCount = this.connectedPeerIds.size
    let nextStatus = this.connectionState.status
    let nextLastError = this.connectionState.lastError

    if (connectedRelays > 0 || peerCount > 0) {
      nextStatus = 'connected'
      if (this.connectionState.status !== 'connected') {
        nextLastError = null
      }
    } else if (this.connectionState.status === 'connected') {
      nextStatus = 'reconnecting'
    }

    if (
      connectedRelays !== this.connectionState.connectedRelays ||
      totalRelays !== this.connectionState.totalRelays ||
      peerCount !== this.connectionState.peerCount ||
      nextStatus !== this.connectionState.status ||
      nextLastError !== this.connectionState.lastError
    ) {
      this.updateConnectionState({
        connectedRelays,
        totalRelays,
        peerCount,
        status: nextStatus,
        lastError: nextLastError,
      })
    }
  }

  private updateConnectionState(patch: Partial<RoomConnectionState>): void {
    this.connectionState = {
      ...this.connectionState,
      ...patch,
    }
    this.emitConnectionStateChanged()
  }

  private emitConnectionStateChanged(): void {
    const snapshot = this.getConnectionState()
    for (const listener of this.connectionListeners) {
      try {
        listener(snapshot)
      } catch (err) {
        console.error('[p2pRoom] connectionState listener error:', err)
      }
    }
  }

  private emitPeersChanged(): void {
    const peers = this.getPeers()
    for (const listener of this.peersListeners) {
      try {
        listener(peers)
      } catch (err) {
        console.error('[p2pRoom] peers listener error:', err)
      }
    }
  }

  private emitMessagesChanged(): void {
    const messages = this.getMessages()
    for (const listener of this.messagesListeners) {
      try {
        listener(messages)
      } catch (err) {
        console.error('[p2pRoom] messages listener error:', err)
      }
    }
  }
}

export const p2pRoom = new P2PRoomService()
