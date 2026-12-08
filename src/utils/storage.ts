import type { TurnServerConfig } from 'trystero'
import type { JoinRoomOptions } from '../services/p2pRoom.ts'
import { IDENTITY_STORAGE_KEY, ROOM_HISTORY_STORAGE_PREFIX } from '../types/protocol.ts'

export const RECENT_GROUPS_STORAGE_KEY = 'peer-drop:recent-groups:v1' as const
export const NETWORK_SETTINGS_STORAGE_KEY = 'peer-drop:network-settings:v1' as const
const MAX_RECENT_GROUPS = 24

export const DEFAULT_STUN_SERVERS = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
  'stun:stun2.l.google.com:19302',
  'stun:stun.cloudflare.com:3478',
] as const

export interface RecentGroupRecord {
  roomId: string
  groupName: string
  password: string
  lastJoinedAt: number
  lastMessagePreview?: string
  lastMessageAt?: number
}

export interface CustomIceServer {
  id: string
  urls: string
  username?: string
  credential?: string
  enabled: boolean
}

export interface NetworkSettings {
  iceServers: CustomIceServer[]
  overrideDefaultStun: boolean
  customRelayUrls: string[]
  relayRedundancy: number
}

export interface LocalStorageStats {
  totalBytes: number
  identityBytes: number
  historyBytes: number
  historyRoomCount: number
  recentGroupCount: number
  settingsBytes: number
}

export function createDefaultNetworkSettings(): NetworkSettings {
  return {
    iceServers: [],
    overrideDefaultStun: false,
    customRelayUrls: [],
    relayRedundancy: 6,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isValidIceServerUrl(raw: string): boolean {
  const trimmed = raw.trim()
  return /^(stuns?|turns?):[^\s]+$/i.test(trimmed)
}

export function isValidRelayUrl(raw: string): boolean {
  const trimmed = raw.trim()
  return /^wss?:\/\/[^\s]+$/i.test(trimmed)
}

export function loadRecentGroups(): RecentGroupRecord[] {
  try {
    const raw = localStorage.getItem(RECENT_GROUPS_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []

    const valid: RecentGroupRecord[] = []
    for (const item of parsed) {
      if (!isRecord(item)) continue
      if (
        typeof item.roomId === 'string' &&
        item.roomId.length > 0 &&
        typeof item.groupName === 'string' &&
        item.groupName.trim().length > 0 &&
        typeof item.password === 'string' &&
        item.password.length > 0 &&
        typeof item.lastJoinedAt === 'number' &&
        Number.isFinite(item.lastJoinedAt)
      ) {
        valid.push({
          roomId: item.roomId,
          groupName: item.groupName.trim(),
          password: item.password,
          lastJoinedAt: item.lastJoinedAt,
          ...(typeof item.lastMessagePreview === 'string'
            ? { lastMessagePreview: item.lastMessagePreview }
            : {}),
          ...(typeof item.lastMessageAt === 'number' && Number.isFinite(item.lastMessageAt)
            ? { lastMessageAt: item.lastMessageAt }
            : {}),
        })
      }
    }

    return valid.sort((a, b) => b.lastJoinedAt - a.lastJoinedAt).slice(0, MAX_RECENT_GROUPS)
  } catch {
    return []
  }
}

export function saveRecentGroups(groups: RecentGroupRecord[]): void {
  try {
    const trimmed = [...groups]
      .sort((a, b) => b.lastJoinedAt - a.lastJoinedAt)
      .slice(0, MAX_RECENT_GROUPS)
    localStorage.setItem(RECENT_GROUPS_STORAGE_KEY, JSON.stringify(trimmed))
  } catch {
    // ignore storage quota errors
  }
}

export function upsertRecentGroup(
  current: RecentGroupRecord[],
  record: RecentGroupRecord,
): RecentGroupRecord[] {
  const existing = current.find((item) => item.roomId === record.roomId)
  const merged: RecentGroupRecord = {
    ...existing,
    ...record,
    lastJoinedAt: record.lastJoinedAt,
  }
  const next = [merged, ...current.filter((item) => item.roomId !== record.roomId)].slice(
    0,
    MAX_RECENT_GROUPS,
  )
  saveRecentGroups(next)
  return next
}

export function removeRecentGroup(
  current: RecentGroupRecord[],
  roomId: string,
): RecentGroupRecord[] {
  const next = current.filter((item) => item.roomId !== roomId)
  saveRecentGroups(next)
  return next
}

export function updateRecentGroupPreview(
  current: RecentGroupRecord[],
  roomId: string,
  preview: string,
  timestamp: number,
): RecentGroupRecord[] {
  let changed = false
  const next = current.map((item) => {
    if (item.roomId !== roomId) return item
    if (item.lastMessagePreview === preview && item.lastMessageAt === timestamp) {
      return item
    }
    changed = true
    return {
      ...item,
      lastMessagePreview: preview,
      lastMessageAt: timestamp,
    }
  })
  if (changed) {
    saveRecentGroups(next)
  }
  return changed ? next : current
}

export function loadNetworkSettings(): NetworkSettings {
  const defaults = createDefaultNetworkSettings()
  try {
    const raw = localStorage.getItem(NETWORK_SETTINGS_STORAGE_KEY)
    if (!raw) return defaults
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return defaults

    const iceServers: CustomIceServer[] = []
    if (Array.isArray(parsed.iceServers)) {
      for (const item of parsed.iceServers) {
        if (!isRecord(item)) continue
        if (
          typeof item.id === 'string' &&
          item.id.length > 0 &&
          typeof item.urls === 'string' &&
          isValidIceServerUrl(item.urls)
        ) {
          iceServers.push({
            id: item.id,
            urls: item.urls.trim(),
            ...(typeof item.username === 'string' && item.username.trim()
              ? { username: item.username.trim() }
              : {}),
            ...(typeof item.credential === 'string' && item.credential.trim()
              ? { credential: item.credential.trim() }
              : {}),
            enabled: item.enabled !== false,
          })
        }
      }
    }

    const customRelayUrls = Array.isArray(parsed.customRelayUrls)
      ? parsed.customRelayUrls
          .filter((item): item is string => typeof item === 'string' && isValidRelayUrl(item))
          .map((item) => item.trim())
      : []

    const rawRedundancy =
      typeof parsed.relayRedundancy === 'number' && Number.isFinite(parsed.relayRedundancy)
        ? Math.floor(parsed.relayRedundancy)
        : defaults.relayRedundancy
    const relayRedundancy = Math.max(1, Math.min(12, rawRedundancy))

    return {
      iceServers,
      overrideDefaultStun: parsed.overrideDefaultStun === true,
      customRelayUrls: Array.from(new Set(customRelayUrls)),
      relayRedundancy,
    }
  } catch {
    return defaults
  }
}

export function saveNetworkSettings(settings: NetworkSettings): void {
  try {
    localStorage.setItem(NETWORK_SETTINGS_STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // ignore storage errors
  }
}

export function resetNetworkSettings(): NetworkSettings {
  const defaults = createDefaultNetworkSettings()
  try {
    localStorage.removeItem(NETWORK_SETTINGS_STORAGE_KEY)
  } catch {
    // ignore storage errors
  }
  return defaults
}

export function buildJoinNetworkOptions(
  settings: NetworkSettings,
): Pick<JoinRoomOptions, 'relayUrls' | 'relayRedundancy' | 'rtcConfig' | 'turnConfig'> {
  const enabledIce = settings.iceServers
    .filter((entry) => entry.enabled && isValidIceServerUrl(entry.urls))
    .map<TurnServerConfig>((entry) => ({
      urls: entry.urls.trim(),
      ...(entry.username?.trim() ? { username: entry.username.trim() } : {}),
      ...(entry.credential?.trim() ? { credential: entry.credential.trim() } : {}),
    }))

  const options: Pick<
    JoinRoomOptions,
    'relayUrls' | 'relayRedundancy' | 'rtcConfig' | 'turnConfig'
  > = {
    relayRedundancy: settings.relayRedundancy,
  }

  if (settings.customRelayUrls.length > 0) {
    options.relayUrls = settings.customRelayUrls
  }

  if (enabledIce.length > 0) {
    if (settings.overrideDefaultStun) {
      options.rtcConfig = {
        iceServers: enabledIce.map((entry) => ({
          urls: entry.urls,
          ...(entry.username ? { username: entry.username } : {}),
          ...(entry.credential ? { credential: entry.credential } : {}),
        })),
      }
    } else {
      options.turnConfig = enabledIce
    }
  }

  return options
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

export function getLocalStorageStats(): LocalStorageStats {
  let totalBytes = 0
  let identityBytes = 0
  let historyBytes = 0
  let historyRoomCount = 0
  let recentGroupCount = 0
  let settingsBytes = 0

  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (!key || !key.startsWith('peer-drop:')) continue
      const val = localStorage.getItem(key) ?? ''
      const bytes = utf8ByteLength(key) + utf8ByteLength(val)
      totalBytes += bytes

      if (key === IDENTITY_STORAGE_KEY) {
        identityBytes += bytes
      } else if (key.startsWith(ROOM_HISTORY_STORAGE_PREFIX)) {
        historyBytes += bytes
        historyRoomCount += 1
      } else if (key === RECENT_GROUPS_STORAGE_KEY) {
        settingsBytes += bytes
        try {
          const parsed: unknown = JSON.parse(val)
          if (Array.isArray(parsed)) {
            recentGroupCount = parsed.length
          }
        } catch {
          // ignore
        }
      } else if (key === NETWORK_SETTINGS_STORAGE_KEY) {
        settingsBytes += bytes
      }
    }
  } catch {
    // ignore
  }

  return {
    totalBytes,
    identityBytes,
    historyBytes,
    historyRoomCount,
    recentGroupCount,
    settingsBytes,
  }
}

export function clearAllRoomHistories(): number {
  let removed = 0
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (key && key.startsWith(ROOM_HISTORY_STORAGE_PREFIX)) {
        keysToRemove.push(key)
      }
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key)
      removed += 1
    }
  } catch {
    // ignore
  }
  return removed
}
