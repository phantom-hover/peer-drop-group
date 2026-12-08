import {
  IDENTITY_BUNDLE_VERSION,
  IDENTITY_STORAGE_KEY,
  type EcPrivateKeyJwk,
  type EcPublicKeyJwk,
  type ExportedIdentityBundle,
  type LocalIdentity,
} from '../types/protocol.ts'

const ECDSA_KEY_GEN_PARAMS: EcKeyGenParams = {
  name: 'ECDSA',
  namedCurve: 'P-256',
}

const ECDSA_IMPORT_PARAMS: EcKeyImportParams = {
  name: 'ECDSA',
  namedCurve: 'P-256',
}

const ECDSA_SIGN_PARAMS: EcdsaParams = {
  name: 'ECDSA',
  hash: 'SHA-256',
}

const IDENTITY_FINGERPRINT_HEX_LEN = 16
const MAX_VERIFY_KEY_CACHE_SIZE = 512
const SELF_TEST_CHALLENGE = 'peer-drop-group:identity-keypair-self-test:v1'

export const AVATAR_COLOR_PALETTE = [
  '#059669', // emerald-600
  '#2563eb', // blue-600
  '#4f46e5', // indigo-600
  '#7c3aed', // violet-600
  '#db2777', // pink-600
  '#e11d48', // rose-600
  '#d97706', // amber-600
  '#0d9488', // teal-600
  '#0284c7', // sky-600
  '#ea580c', // orange-600
] as const

const textEncoder = new TextEncoder()

let cachedLocalIdentity: LocalIdentity | null = null
let cachedSigningKey: { fingerprint: string; key: CryptoKey } | null = null
const verifyKeyCache = new Map<string, CryptoKey>()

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

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> | null {
  if (!input || !/^[A-Za-z0-9_-]+$/.test(input)) {
    return null
  }
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/')
    const padLen = (4 - (padded.length % 4)) % 4
    const base64 = padded + '='.repeat(padLen)
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes
  } catch {
    return null
  }
}

/**
 * 确定性 JSON 序列化：递归按 key 字典序排列，忽略 undefined 字段，保证签名跨端字节一致
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJsonStringify(item))).join(',')}]`
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
  const entries = keys.map(
    (key) => `${JSON.stringify(key)}:${canonicalJsonStringify(record[key])}`,
  )
  return `{${entries.join(',')}}`
}

function toSignableBytes(data: unknown): Uint8Array<ArrayBuffer> {
  if (data instanceof Uint8Array) {
    const copy = new Uint8Array(data.byteLength)
    copy.set(data)
    return copy
  }
  if (typeof data === 'string') {
    return encodeUtf8(data)
  }
  return encodeUtf8(canonicalJsonStringify(data))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function isValidPublicKeyJwk(value: unknown): value is EcPublicKeyJwk {
  if (!isRecord(value)) return false
  return (
    value.kty === 'EC' &&
    value.crv === 'P-256' &&
    isNonEmptyString(value.x) &&
    isNonEmptyString(value.y) &&
    value.d === undefined
  )
}

export function isValidPrivateKeyJwk(value: unknown): value is EcPrivateKeyJwk {
  if (!isRecord(value)) return false
  return (
    value.kty === 'EC' &&
    value.crv === 'P-256' &&
    isNonEmptyString(value.x) &&
    isNonEmptyString(value.y) &&
    isNonEmptyString(value.d)
  )
}

function normalizePublicKeyJwk(jwk: JsonWebKey): EcPublicKeyJwk {
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y) {
    throw new Error('无效的 ECDSA P-256 公钥 JWK')
  }
  return {
    kty: 'EC',
    crv: 'P-256',
    x: jwk.x,
    y: jwk.y,
  }
}

function normalizePrivateKeyJwk(jwk: JsonWebKey): EcPrivateKeyJwk {
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y || !jwk.d) {
    throw new Error('无效的 ECDSA P-256 私钥 JWK')
  }
  return {
    kty: 'EC',
    crv: 'P-256',
    x: jwk.x,
    y: jwk.y,
    d: jwk.d,
  }
}

function pickAvatarColor(fingerprint: string): string {
  let hash = 0
  for (let i = 0; i < fingerprint.length; i += 1) {
    hash = (hash * 31 + fingerprint.charCodeAt(i)) >>> 0
  }
  return AVATAR_COLOR_PALETTE[hash % AVATAR_COLOR_PALETTE.length]!
}

function sanitizeNickname(raw: string | undefined, fallbackId: string): string {
  const trimmed = raw?.trim() ?? ''
  if (!trimmed) {
    return `成员-${fallbackId.slice(0, 4).toUpperCase()}`
  }
  return trimmed.slice(0, 32)
}

function sanitizeAvatarColor(raw: string | undefined, fallbackId: string): string {
  const trimmed = raw?.trim() ?? ''
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed
  }
  return pickAvatarColor(fallbackId)
}

/**
 * 对标准化后的公钥 JWK 计算 SHA-256 摘要，返回不可伪造的短十六进制身份指纹 ID
 */
export async function deriveIdentityId(publicKeyJwk: EcPublicKeyJwk): Promise<string> {
  const subtle = assertWebCrypto()
  const canonicalPub = canonicalJsonStringify({
    crv: publicKeyJwk.crv,
    kty: publicKeyJwk.kty,
    x: publicKeyJwk.x,
    y: publicKeyJwk.y,
  })
  const digest = await subtle.digest('SHA-256', encodeUtf8(canonicalPub))
  return bytesToHex(new Uint8Array(digest)).slice(0, IDENTITY_FINGERPRINT_HEX_LEN)
}

async function importPrivateCryptoKey(privateKeyJwk: EcPrivateKeyJwk): Promise<CryptoKey> {
  const subtle = assertWebCrypto()
  return subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x: privateKeyJwk.x,
      y: privateKeyJwk.y,
      d: privateKeyJwk.d,
      ext: true,
    },
    ECDSA_IMPORT_PARAMS,
    false,
    ['sign'],
  )
}

async function importPublicCryptoKey(publicKeyJwk: EcPublicKeyJwk): Promise<CryptoKey> {
  const cacheKey = `${publicKeyJwk.x}.${publicKeyJwk.y}`
  const cached = verifyKeyCache.get(cacheKey)
  if (cached) {
    return cached
  }
  const subtle = assertWebCrypto()
  const key = await subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x: publicKeyJwk.x,
      y: publicKeyJwk.y,
      ext: true,
    },
    ECDSA_IMPORT_PARAMS,
    false,
    ['verify'],
  )
  if (verifyKeyCache.size >= MAX_VERIFY_KEY_CACHE_SIZE) {
    const oldest = verifyKeyCache.keys().next().value
    if (oldest !== undefined) {
      verifyKeyCache.delete(oldest)
    }
  }
  verifyKeyCache.set(cacheKey, key)
  return key
}

async function verifyKeyPairMatch(
  privateKey: CryptoKey,
  publicKey: CryptoKey,
): Promise<boolean> {
  const subtle = assertWebCrypto()
  const challenge = encodeUtf8(SELF_TEST_CHALLENGE)
  const signature = await subtle.sign(ECDSA_SIGN_PARAMS, privateKey, challenge)
  return subtle.verify(ECDSA_SIGN_PARAMS, publicKey, signature, challenge)
}

function persistLocalIdentity(identity: LocalIdentity): void {
  cachedLocalIdentity = identity
  try {
    localStorage.setItem(IDENTITY_STORAGE_KEY, JSON.stringify(identity))
  } catch (err) {
    throw new Error(
      `无法将身份写入 localStorage：${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

function readStoredIdentityRaw(): unknown | null {
  try {
    const raw = localStorage.getItem(IDENTITY_STORAGE_KEY)
    if (!raw) return null
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

async function validateAndHydrateIdentity(raw: unknown): Promise<{
  identity: LocalIdentity
  signingKey: CryptoKey
}> {
  if (!isRecord(raw)) {
    throw new Error('身份数据格式无效：必须为 JSON 对象')
  }

  const rawPub = raw.publicKeyJwk
  const rawPriv = raw.privateKeyJwk
  if (!isValidPublicKeyJwk(rawPub)) {
    throw new Error('身份数据缺少有效的 ECDSA P-256 公钥（publicKeyJwk）')
  }
  if (!isValidPrivateKeyJwk(rawPriv)) {
    throw new Error('身份数据缺少有效的 ECDSA P-256 私钥（privateKeyJwk）')
  }
  if (rawPub.x !== rawPriv.x || rawPub.y !== rawPriv.y) {
    throw new Error('公钥与私钥的椭圆曲线坐标不匹配')
  }

  const publicKeyJwk = normalizePublicKeyJwk(rawPub)
  const privateKeyJwk = normalizePrivateKeyJwk(rawPriv)
  const expectedId = await deriveIdentityId(publicKeyJwk)

  if (typeof raw.id === 'string' && raw.id.length > 0 && raw.id !== expectedId) {
    throw new Error('身份指纹 ID 与公钥摘要不匹配，密钥包可能已被篡改')
  }

  const [signingKey, verifyKey] = await Promise.all([
    importPrivateCryptoKey(privateKeyJwk),
    importPublicCryptoKey(publicKeyJwk),
  ])

  const matched = await verifyKeyPairMatch(signingKey, verifyKey)
  if (!matched) {
    throw new Error('公私钥自检验签失败，密钥对无效')
  }

  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt > 0
      ? raw.createdAt
      : Date.now()

  const identity: LocalIdentity = {
    id: expectedId,
    nickname: sanitizeNickname(typeof raw.nickname === 'string' ? raw.nickname : undefined, expectedId),
    avatarColor: sanitizeAvatarColor(
      typeof raw.avatarColor === 'string' ? raw.avatarColor : undefined,
      expectedId,
    ),
    publicKeyJwk,
    privateKeyJwk,
    createdAt,
  }

  return { identity, signingKey }
}

/**
 * 生成全新的本地 ECDSA P-256 身份并持久化到 localStorage
 */
export async function createLocalIdentity(options?: {
  nickname?: string
  avatarColor?: string
}): Promise<LocalIdentity> {
  const subtle = assertWebCrypto()
  const keyPair = await subtle.generateKey(ECDSA_KEY_GEN_PARAMS, true, ['sign', 'verify'])

  const [exportedPub, exportedPriv] = await Promise.all([
    subtle.exportKey('jwk', keyPair.publicKey),
    subtle.exportKey('jwk', keyPair.privateKey),
  ])

  const publicKeyJwk = normalizePublicKeyJwk(exportedPub)
  const privateKeyJwk = normalizePrivateKeyJwk(exportedPriv)
  const id = await deriveIdentityId(publicKeyJwk)

  const identity: LocalIdentity = {
    id,
    nickname: sanitizeNickname(options?.nickname, id),
    avatarColor: sanitizeAvatarColor(options?.avatarColor, id),
    publicKeyJwk,
    privateKeyJwk,
    createdAt: Date.now(),
  }

  persistLocalIdentity(identity)
  cachedSigningKey = { fingerprint: id, key: keyPair.privateKey }
  verifyKeyCache.set(`${publicKeyJwk.x}.${publicKeyJwk.y}`, keyPair.publicKey)

  return identity
}

/**
 * 读取本地持久化的用户身份；若首次启动无记录或数据损坏则自动生成新身份并保存
 */
export async function getOrCreateLocalIdentity(): Promise<LocalIdentity> {
  if (cachedLocalIdentity) {
    return cachedLocalIdentity
  }

  const stored = readStoredIdentityRaw()
  if (stored !== null) {
    try {
      const { identity, signingKey } = await validateAndHydrateIdentity(stored)
      persistLocalIdentity(identity)
      cachedSigningKey = { fingerprint: identity.id, key: signingKey }
      return identity
    } catch {
      // 本地存储损坏时自动降级重建全新身份
    }
  }

  return createLocalIdentity()
}

/**
 * 获取当前内存缓存的本地身份（同步，尚未初始化时返回 null）
 */
export function getCachedLocalIdentity(): LocalIdentity | null {
  return cachedLocalIdentity
}

/**
 * 更新本地用户昵称和/或头像色，并持久化到 localStorage
 */
export async function updateLocalIdentityProfile(updates: {
  nickname?: string
  avatarColor?: string
}): Promise<LocalIdentity> {
  const current = await getOrCreateLocalIdentity()
  const next: LocalIdentity = {
    ...current,
    nickname:
      updates.nickname !== undefined
        ? sanitizeNickname(updates.nickname, current.id)
        : current.nickname,
    avatarColor:
      updates.avatarColor !== undefined
        ? sanitizeAvatarColor(updates.avatarColor, current.id)
        : current.avatarColor,
  }
  persistLocalIdentity(next)
  return next
}

/**
 * 将当前本地身份导出为版本化 JSON 密钥文本，用于跨设备备份与恢复
 */
export function exportIdentity(identity?: LocalIdentity): string {
  const target = identity ?? cachedLocalIdentity ?? (() => {
    const raw = readStoredIdentityRaw()
    return isRecord(raw) ? (raw as unknown as LocalIdentity) : null
  })()

  if (!target) {
    throw new Error('当前不存在可导出的本地身份，请先初始化身份')
  }

  const bundle: ExportedIdentityBundle = {
    version: IDENTITY_BUNDLE_VERSION,
    identity: {
      id: target.id,
      nickname: target.nickname,
      avatarColor: target.avatarColor,
      publicKeyJwk: {
        kty: target.publicKeyJwk.kty,
        crv: target.publicKeyJwk.crv,
        x: target.publicKeyJwk.x,
        y: target.publicKeyJwk.y,
      },
      privateKeyJwk: {
        kty: target.privateKeyJwk.kty,
        crv: target.privateKeyJwk.crv,
        x: target.privateKeyJwk.x,
        y: target.privateKeyJwk.y,
        d: target.privateKeyJwk.d,
      },
      createdAt: target.createdAt,
    },
  }

  return JSON.stringify(bundle, null, 2)
}

/**
 * 从导出的密钥文本恢复身份：校验结构、导入密钥并执行公私钥匹配自检后覆盖写入 localStorage
 */
export async function importIdentity(rawJson: string): Promise<LocalIdentity> {
  const trimmed = rawJson.trim()
  if (!trimmed) {
    throw new Error('密钥文本不能为空')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed) as unknown
  } catch {
    throw new Error('密钥文本不是合法的 JSON 格式')
  }

  if (!isRecord(parsed)) {
    throw new Error('密钥文本格式无效')
  }

  let candidateIdentity: unknown
  if ('version' in parsed && 'identity' in parsed) {
    if (parsed.version !== IDENTITY_BUNDLE_VERSION) {
      throw new Error(`不支持的密钥包版本：${String(parsed.version)}`)
    }
    candidateIdentity = parsed.identity
  } else {
    throw new Error('密钥包缺少 version 或 identity 字段，请使用导出的完整密钥文本')
  }

  const { identity, signingKey } = await validateAndHydrateIdentity(candidateIdentity)
  persistLocalIdentity(identity)
  cachedSigningKey = { fingerprint: identity.id, key: signingKey }
  return identity
}

async function resolveSigningKey(privateKeyJwk?: EcPrivateKeyJwk): Promise<CryptoKey> {
  if (privateKeyJwk) {
    const id = await deriveIdentityId({
      kty: privateKeyJwk.kty,
      crv: privateKeyJwk.crv,
      x: privateKeyJwk.x,
      y: privateKeyJwk.y,
    })
    if (cachedSigningKey && cachedSigningKey.fingerprint === id) {
      return cachedSigningKey.key
    }
    return importPrivateCryptoKey(privateKeyJwk)
  }

  const local = await getOrCreateLocalIdentity()
  if (cachedSigningKey && cachedSigningKey.fingerprint === local.id) {
    return cachedSigningKey.key
  }
  const key = await importPrivateCryptoKey(local.privateKeyJwk)
  cachedSigningKey = { fingerprint: local.id, key }
  return key
}

/**
 * 使用本地 ECDSA P-256 私钥对任意数据（字符串、Uint8Array 或 JSON 对象）签名，返回 Base64URL 签名字符串
 */
export async function signPayload(
  data: unknown,
  privateKeyJwk?: EcPrivateKeyJwk,
): Promise<string> {
  const subtle = assertWebCrypto()
  const key = await resolveSigningKey(privateKeyJwk)
  const payloadBytes = toSignableBytes(data)
  const signatureBuffer = await subtle.sign(ECDSA_SIGN_PARAMS, key, payloadBytes)
  return bytesToBase64Url(new Uint8Array(signatureBuffer))
}

/**
 * 使用指定 ECDSA P-256 公钥校验数据签名，防伪造与篡改
 */
export async function verifyPayload(
  publicKeyJwk: EcPublicKeyJwk,
  data: unknown,
  signature: string,
): Promise<boolean> {
  if (!isValidPublicKeyJwk(publicKeyJwk) || typeof signature !== 'string' || !signature) {
    return false
  }
  const signatureBytes = base64UrlToBytes(signature)
  if (!signatureBytes || signatureBytes.byteLength === 0) {
    return false
  }

  try {
    const subtle = assertWebCrypto()
    const verifyKey = await importPublicCryptoKey(publicKeyJwk)
    const payloadBytes = toSignableBytes(data)
    return await subtle.verify(ECDSA_SIGN_PARAMS, verifyKey, signatureBytes, payloadBytes)
  } catch {
    return false
  }
}
