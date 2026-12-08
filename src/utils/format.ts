export type MessageSegment =
  | { type: 'text'; content: string }
  | { type: 'code'; language: string; code: string }

export type TextToken =
  | { type: 'text'; value: string }
  | { type: 'link'; value: string }

export function getAvatarLabel(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return '?'
  return Array.from(trimmed)[0]?.toUpperCase() ?? '?'
}

export function formatClockTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

export function formatFullTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

export function formatTimelineDivider(timestamp: number): string {
  const date = new Date(timestamp)
  const now = new Date()
  const timeStr = formatClockTime(timestamp)

  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()

  if (sameDay) {
    return timeStr
  }

  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()

  if (isYesterday) {
    return `昨天 ${timeStr}`
  }

  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${timeStr}`
  }

  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${timeStr}`
}

export function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} 小时前`
  const date = new Date(timestamp)
  const now = new Date()
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}/${date.getDate()}`
  }
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
}

/**
 * 解析文本消息中的 Markdown 代码块（```lang\n...\n```），支持单代码块与图文混排
 */
export function parseMessageSegments(content: string): MessageSegment[] {
  const segments: MessageSegment[] = []
  const fenceRegex = /```([a-zA-Z0-9_+#.-]*)[ \t]*\r?\n([\s\S]*?)```/g
  let lastIndex = 0

  for (const match of content.matchAll(fenceRegex)) {
    const matchIndex = match.index ?? 0
    if (matchIndex > lastIndex) {
      const before = content.slice(lastIndex, matchIndex).replace(/^\n+|\n+$/g, '')
      if (before.length > 0) {
        segments.push({ type: 'text', content: before })
      }
    }

    const rawLang = (match[1] ?? '').trim()
    const rawCode = (match[2] ?? '').replace(/\r?\n$/, '')
    segments.push({
      type: 'code',
      language: rawLang || 'text',
      code: rawCode,
    })

    lastIndex = matchIndex + match[0].length
  }

  if (lastIndex < content.length) {
    const trailing =
      lastIndex === 0 ? content : content.slice(lastIndex).replace(/^\n+|\n+$/g, '')
    if (trailing.length > 0) {
      segments.push({ type: 'text', content: trailing })
    }
  }

  if (segments.length === 0) {
    segments.push({ type: 'text', content })
  }

  return segments
}

export function splitTextWithLinks(text: string): TextToken[] {
  const urlRegex = /https?:\/\/[^\s<>"'`]+/g
  const tokens: TextToken[] = []
  let lastIndex = 0

  for (const match of text.matchAll(urlRegex)) {
    const index = match.index ?? 0
    if (index > lastIndex) {
      tokens.push({ type: 'text', value: text.slice(lastIndex, index) })
    }
    let url = match[0]
    let suffix = ''
    while (/[.,;:!?)]$/.test(url)) {
      suffix = url.slice(-1) + suffix
      url = url.slice(0, -1)
    }
    if (url.length > 0) {
      tokens.push({ type: 'link', value: url })
    }
    if (suffix.length > 0) {
      tokens.push({ type: 'text', value: suffix })
    }
    lastIndex = index + match[0].length
  }

  if (lastIndex < text.length) {
    tokens.push({ type: 'text', value: text.slice(lastIndex) })
  }

  return tokens
}

export function generateRoomPassword(length = 12): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'
  const bytes = new Uint8Array(length)
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  let result = ''
  for (let i = 0; i < length; i += 1) {
    result += alphabet[bytes[i]! % alphabet.length]!
  }
  return result
}

export function summarizeMessageForList(content: string, kind: 'text' | 'share' | 'system'): string {
  if (kind === 'share') {
    return `[文件] ${content}`
  }
  const trimmed = content.trim()
  if (/^```/.test(trimmed)) {
    const langMatch = /^```([a-zA-Z0-9_+#.-]*)/.exec(trimmed)
    const lang = langMatch?.[1] ? ` ${langMatch[1]}` : ''
    return `[代码片段${lang}]`
  }
  const singleLine = trimmed.replace(/\s+/g, ' ')
  return singleLine.length > 36 ? `${singleLine.slice(0, 36)}…` : singleLine
}
