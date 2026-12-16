import { toOldMusicInfo } from '@/utils'
import musicSdk from '@/utils/musicSdk'
import { splitSingers } from './profile'
import type { RoamCommentItem } from './types'

const CACHE_LIMIT = 50
const FETCH_TIMEOUT_MS = 6000
const SPAM_RXP = /(?:加微|微信|vx|v信|互赞|刷赞|广告|代刷|兼职|加群|qq群|http:\/\/|https:\/\/|点我主页|看我主页|淘宝|拼多多)/i

export interface CuratedCommentsResult {
  cardComments: RoamCommentItem[]
  allComments: RoamCommentItem[]
}

const commentCache = new Map<string, CuratedCommentsResult>()

const withTimeout = async<T>(promise: Promise<T>, ms = FETCH_TIMEOUT_MS): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('comment timeout'))
    }, ms)
  })
  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const normalizeRawComments = (rawList: any[]): RoamCommentItem[] => {
  if (!Array.isArray(rawList)) return []
  const seen = new Set<string>()
  const items: RoamCommentItem[] = []

  for (const raw of rawList) {
    const rawText: string = typeof raw?.text === 'string' ? raw.text : ''
    const cleaned = rawText.replace(/\r/g, '').replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim()
    if (!cleaned || cleaned.length < 6 || cleaned.length > 300) continue
    if (SPAM_RXP.test(cleaned)) continue
    if (seen.has(cleaned)) continue
    seen.add(cleaned)

    const likedCount = typeof raw?.likedCount === 'number' && Number.isFinite(raw.likedCount)
      ? raw.likedCount
      : 0

    items.push({
      id: String(raw?.id ?? `${items.length}_${cleaned.slice(0, 8)}`),
      text: cleaned,
      userName: String(raw?.userName ?? '乐迷').trim() || '乐迷',
      likedCount,
      timeStr: typeof raw?.timeStr === 'string' ? raw.timeStr : undefined,
      location: typeof raw?.location === 'string' ? raw.location : undefined,
    })
  }

  return items.sort((a, b) => b.likedCount - a.likedCount)
}

const fetchHotCommentsByOldInfo = async(source: 'wy' | 'tx', oldInfo: any): Promise<RoamCommentItem[]> => {
  const commentApi = (musicSdk as Record<string, any>)[source]?.comment
  if (!commentApi) return []

  try {
    if (commentApi.getHotComment) {
      const res = await withTimeout(commentApi.getHotComment(oldInfo, 1, 30) as Promise<{ comments?: any[] }>)
      const normalized = normalizeRawComments(res?.comments ?? [])
      if (normalized.length) return normalized
    }
  } catch {
    // 尝试普通评论接口降级
  }

  try {
    if (commentApi.getComment) {
      const res = await withTimeout(commentApi.getComment(oldInfo, 1, 20) as Promise<{ comments?: any[] }>)
      return normalizeRawComments(res?.comments ?? [])
    }
  } catch {
    // 忽略评论失败
  }

  return []
}

const borrowHotCommentsFromSource = async(
  targetSource: 'wy' | 'tx',
  musicInfo: LX.Music.MusicInfo,
): Promise<RoamCommentItem[]> => {
  const searchApi = (musicSdk as Record<string, any>)[targetSource]?.musicSearch?.search
  if (!searchApi) return []

  const primarySinger = splitSingers(musicInfo.singer)[0] ?? ''
  const keyword = `${musicInfo.name} ${primarySinger}`.trim()
  if (!keyword) return []

  try {
    const res = await withTimeout(searchApi(keyword, 1, 5) as Promise<{ list?: any[] }>)
    const list = res?.list ?? []
    if (!list.length) return []

    const normName = musicInfo.name.toLowerCase().replace(/\s+/g, '')
    const best = list.find((item: any) =>
      String(item?.name ?? '').toLowerCase().replace(/\s+/g, '') === normName,
    ) ?? list[0]
    if (!best) return []

    return await fetchHotCommentsByOldInfo(targetSource, best)
  } catch {
    return []
  }
}

const buildResult = (allComments: RoamCommentItem[]): CuratedCommentsResult => {
  const cardComments = allComments.filter(c => c.text.length >= 8 && c.text.length <= 90).slice(0, 12)
  return {
    cardComments: cardComments.length ? cardComments : allComments.slice(0, 8),
    allComments: allComments.slice(0, 30),
  }
}

const setCache = (musicId: string, result: CuratedCommentsResult) => {
  commentCache.set(musicId, result)
  if (commentCache.size > CACHE_LIMIT) {
    const firstKey = commentCache.keys().next().value
    if (firstKey) commentCache.delete(firstKey)
  }
}

export const fetchCuratedComments = async(musicInfo: LX.Music.MusicInfo | null): Promise<CuratedCommentsResult> => {
  if (!musicInfo?.id || !musicInfo.name) {
    return { cardComments: [], allComments: [] }
  }

  const cached = commentCache.get(musicInfo.id)
  if (cached) return cached

  let collected: RoamCommentItem[] = []

  if (musicInfo.source === 'wy' || musicInfo.source === 'tx') {
    collected = await fetchHotCommentsByOldInfo(musicInfo.source, toOldMusicInfo(musicInfo))
  }

  // 非 wy/tx 源，或热评少于 3 条时跨平台向网易云（兜底 QQ 音乐）借取神评
  if (collected.length < 3) {
    if (musicInfo.source !== 'wy') {
      const wyComments = await borrowHotCommentsFromSource('wy', musicInfo)
      if (wyComments.length > collected.length) collected = wyComments
    }
    if (collected.length < 3 && musicInfo.source !== 'tx') {
      const txComments = await borrowHotCommentsFromSource('tx', musicInfo)
      if (txComments.length > collected.length) collected = txComments
    }
  }

  const result = buildResult(collected)
  setCache(musicInfo.id, result)
  return result
}

export const formatLikedCount = (count: number): string => {
  if (count >= 10000) return `${(count / 10000).toFixed(1)}w`
  return String(count)
}
