import type { PeerInfo } from 'trystero'
import type { CustomIceServer } from './storage.ts'

export type IceTransportKind = 'direct' | 'relay' | 'unknown'

export interface PeerNetworkMetric {
  peerId: string
  rttMs: number | null
  transportType: IceTransportKind
  connectionState: RTCPeerConnectionState
}

export interface RoomNetworkTelemetry {
  avgRttMs: number | null
  minRttMs: number | null
  directCount: number
  relayCount: number
  peers: Record<string, PeerNetworkMetric>
}

export interface IceServerTestResult {
  ok: boolean
  candidateTypes: string[]
  latencyMs: number
  message: string
}

interface CandidatePairReportLike {
  type: string
  state?: string
  nominated?: boolean
  selected?: boolean
  currentRoundTripTime?: number
  localCandidateId?: string
  remoteCandidateId?: string
}

interface CandidateReportLike {
  id: string
  type: string
  candidateType?: string
}

export async function collectRoomNetworkTelemetry(
  rawPeers: Record<string, PeerInfo>,
): Promise<RoomNetworkTelemetry> {
  const entries = Object.entries(rawPeers)
  if (entries.length === 0) {
    return {
      avgRttMs: null,
      minRttMs: null,
      directCount: 0,
      relayCount: 0,
      peers: {},
    }
  }

  const metrics = await Promise.all(
    entries.map(async ([peerId, info]): Promise<PeerNetworkMetric> => {
      const pc = info.connection
      if (!pc) {
        return {
          peerId,
          rttMs: null,
          transportType: 'unknown',
          connectionState: 'new',
        }
      }

      try {
        const report = await pc.getStats()
        const candidates = new Map<string, CandidateReportLike>()
        let activePair: CandidatePairReportLike | null = null

        report.forEach((rawStat) => {
          const stat = rawStat as unknown as CandidatePairReportLike & CandidateReportLike
          if (stat.type === 'local-candidate' || stat.type === 'remote-candidate') {
            candidates.set(stat.id, stat)
          } else if (stat.type === 'candidate-pair') {
            if (
              stat.state === 'succeeded' &&
              (stat.nominated || stat.selected || activePair === null)
            ) {
              activePair = stat
            }
          }
        })

        let rttMs: number | null = null
        let transportType: IceTransportKind = 'unknown'

        if (activePair !== null) {
          const pair = activePair as CandidatePairReportLike
          if (
            typeof pair.currentRoundTripTime === 'number' &&
            Number.isFinite(pair.currentRoundTripTime)
          ) {
            rttMs = Math.max(1, Math.round(pair.currentRoundTripTime * 1000))
          }
          const localCand = pair.localCandidateId
            ? candidates.get(pair.localCandidateId)
            : undefined
          const remoteCand = pair.remoteCandidateId
            ? candidates.get(pair.remoteCandidateId)
            : undefined
          const isRelayed =
            localCand?.candidateType === 'relay' || remoteCand?.candidateType === 'relay'
          if (localCand || remoteCand) {
            transportType = isRelayed ? 'relay' : 'direct'
          }
        }

        return {
          peerId,
          rttMs,
          transportType,
          connectionState: pc.connectionState,
        }
      } catch {
        return {
          peerId,
          rttMs: null,
          transportType: 'unknown',
          connectionState: pc.connectionState,
        }
      }
    }),
  )

  const peers: Record<string, PeerNetworkMetric> = {}
  const rtts: number[] = []
  let directCount = 0
  let relayCount = 0

  for (const metric of metrics) {
    peers[metric.peerId] = metric
    if (metric.rttMs !== null) {
      rtts.push(metric.rttMs)
    }
    if (metric.transportType === 'direct') {
      directCount += 1
    } else if (metric.transportType === 'relay') {
      relayCount += 1
    }
  }

  const avgRttMs =
    rtts.length > 0 ? Math.round(rtts.reduce((sum, val) => sum + val, 0) / rtts.length) : null
  const minRttMs = rtts.length > 0 ? Math.min(...rtts) : null

  return {
    avgRttMs,
    minRttMs,
    directCount,
    relayCount,
    peers,
  }
}

export async function testIceServerConnectivity(
  server: Pick<CustomIceServer, 'urls' | 'username' | 'credential'>,
  timeoutMs = 5000,
): Promise<IceServerTestResult> {
  if (typeof RTCPeerConnection === 'undefined') {
    return {
      ok: false,
      candidateTypes: [],
      latencyMs: 0,
      message: '当前浏览器不支持 RTCPeerConnection',
    }
  }

  const startedAt = performance.now()
  const isTurn = /^turns?:/i.test(server.urls.trim())
  const pc = new RTCPeerConnection({
    iceServers: [
      {
        urls: server.urls.trim(),
        ...(server.username?.trim() ? { username: server.username.trim() } : {}),
        ...(server.credential?.trim() ? { credential: server.credential.trim() } : {}),
      },
    ],
  })

  try {
    const discoveredTypes = new Set<string>()
    let firstRemoteMs: number | null = null

    await new Promise<void>((resolve) => {
      let finished = false
      const done = () => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        resolve()
      }

      const timer = setTimeout(done, timeoutMs)

      pc.onicecandidate = (event) => {
        if (!event.candidate) {
          done()
          return
        }
        const raw = event.candidate.candidate
        const match = /\btyp\s+(host|srflx|prflx|relay)\b/.exec(raw)
        const candType = match?.[1]
        if (candType) {
          discoveredTypes.add(candType)
          if (candType === 'srflx' || candType === 'relay') {
            if (firstRemoteMs === null) {
              firstRemoteMs = Math.max(1, Math.round(performance.now() - startedAt))
            }
            if (!isTurn || candType === 'relay') {
              done()
            }
          }
        }
      }

      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') {
          done()
        }
      }

      pc.createDataChannel('ice-probe')
      void pc
        .createOffer()
        .then((offer) => pc.setLocalDescription(offer))
        .catch(() => done())
    })

    const latencyMs = firstRemoteMs ?? Math.max(1, Math.round(performance.now() - startedAt))
    const types = Array.from(discoveredTypes)
    const hasRelay = discoveredTypes.has('relay')
    const hasSrflx = discoveredTypes.has('srflx')

    if (isTurn) {
      if (hasRelay) {
        return {
          ok: true,
          candidateTypes: types,
          latencyMs,
          message: `TURN 中继可用（获取 relay 候选耗时 ${latencyMs}ms）`,
        }
      }
      return {
        ok: false,
        candidateTypes: types,
        latencyMs,
        message: '未获取到 TURN relay 候选，请检查地址、用户名或凭据',
      }
    }

    if (hasSrflx) {
      return {
        ok: true,
        candidateTypes: types,
        latencyMs,
        message: `STUN 连通正常（获取 srflx 公网映射耗时 ${latencyMs}ms）`,
      }
    }

    return {
      ok: false,
      candidateTypes: types,
      latencyMs,
      message: '未获取到公网 srflx 候选，节点可能不可达或被防火墙拦截',
    }
  } catch (err) {
    return {
      ok: false,
      candidateTypes: [],
      latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
      message: err instanceof Error ? err.message : String(err),
    }
  } finally {
    try {
      pc.close()
    } catch {
      // ignore close error
    }
  }
}
