import { hasDislike } from '@/core/dislikeList'
import { getBoardsList, getListDetail as getBoardListDetail } from '@/core/leaderboard'
import { getList as getSongListPage, getListDetail as getSongListDetail, getSortList, getTags as getSongListTags } from '@/core/songlist'
import type { BoardItem } from '@/store/leaderboard/state'
import type { TagInfo, TagInfoItem } from '@/store/songlist/state'
import { toNewMusicInfo } from '@/utils'
import musicSdk from '@/utils/musicSdk'
import {
  getMusicFingerprint,
  getPositiveSingers,
  getPositiveTags,
  getProfileSnapshot,
  getSingerMinScore,
  getTagScore,
  isInHistory,
  splitSingers,
} from './profile'
import { ROAM_SOURCES, type RoamCandidate, type RoamSource } from './types'

const SEED_TAGS = [
  '流行', '华语', '日系', '欧美', '民谣', '摇滚', 'ACG',
  '电子', '粤语', '古风', 'R&B', '说唱', '轻音乐', '怀旧', '独立',
]

const TAG_SYNONYMS: Record<string, string[]> = {
  日系: ['日语', '日系'],
  日语: ['日语', '日系'],
  独立: ['另类/独立', '独立'],
  'R&B': ['R&B/Soul', 'R&B'],
  ACG: ['ACG', '动漫', '二次元'],
  华语: ['华语', '国语'],
}

const SINGER_SEARCH_SOURCES: RoamSource[] = ['wy', 'tx', 'kg', 'kw']
const PLAYLIST_SOURCES: Array<'wy' | 'tx'> = ['wy', 'tx']

const DIRTY_TITLE_RXP = /(?:伴奏|纯伴奏|卡拉\s*ok|karaoke|instrumental|off\s*vocal|铃声版|彩铃|dj串烧|串烧|喊麦)/i

const MIN_DURATION_SEC = 45
const MAX_DURATION_SEC = 12 * 60
const REQUEST_TIMEOUT_MS = 8000

const cachedTags: Partial<Record<'wy' | 'tx', TagInfo<'wy' | 'tx'>>> = {}
const cachedBoards: Partial<Record<RoamSource, BoardItem[]>> = {}

export const parseIntervalToSeconds = (interval?: string | null): number => {
  if (!interval || typeof interval !== 'string') return 0
  const parts = interval.trim().split(':').map(n => Number(n))
  if (!parts.length || parts.some(n => !Number.isFinite(n) || n < 0)) return 0
  let total = 0
  for (const p of parts) {
    total = total * 60 + p
  }
  return total
}

const withTimeout = async<T>(promise: Promise<T>, ms = REQUEST_TIMEOUT_MS): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('roam request timeout'))
    }, ms)
  })
  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const pickRandom = <T>(arr: readonly T[]): T | null => {
  if (!arr.length) return null
  return arr[Math.floor(Math.random() * arr.length)]
}

const shuffleArray = <T>(arr: T[]): T[] => {
  const copy = [...arr]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = copy[i]
    copy[i] = copy[j]
    copy[j] = tmp
  }
  return copy
}

const pickWeighted = <T extends { weight: number }>(items: readonly T[]): T | null => {
  if (!items.length) return null
  let total = 0
  for (const item of items) {
    total += Math.max(0.1, item.weight)
  }
  let r = Math.random() * total
  for (const item of items) {
    r -= Math.max(0.1, item.weight)
    if (r <= 0) return item
  }
  return items[items.length - 1]
}

const loadPlaylistTags = async(source: 'wy' | 'tx'): Promise<TagInfo<'wy' | 'tx'> | null> => {
  const cached = cachedTags[source]
  if (cached) return cached
  try {
    const info = await withTimeout(getSongListTags(source))
    if (info) {
      cachedTags[source] = info
      return info
    }
  } catch {
    // 忽略单个平台标签拉取失败
  }
  return null
}

const loadBoards = async(source: RoamSource): Promise<BoardItem[]> => {
  const cached = cachedBoards[source]
  if (cached?.length) return cached
  try {
    const list = await withTimeout(getBoardsList(source))
    if (Array.isArray(list) && list.length) {
      cachedBoards[source] = list
      return list
    }
  } catch {
    // 忽略单个平台榜单拉取失败
  }
  return []
}

const findTagItem = (tagInfo: TagInfo<'wy' | 'tx'>, tagName: string): TagInfoItem<'wy' | 'tx'> | null => {
  const candidates = TAG_SYNONYMS[tagName] ?? [tagName]
  const allItems: Array<TagInfoItem<'wy' | 'tx'>> = [...(tagInfo.hotTag ?? [])]
  for (const group of tagInfo.tags ?? []) {
    if (Array.isArray(group.list)) allItems.push(...group.list)
  }
  for (const candidate of candidates) {
    const lower = candidate.toLowerCase()
    const exact = allItems.find(item => item.name.toLowerCase() === lower)
    if (exact) return exact
  }
  for (const candidate of candidates) {
    const lower = candidate.toLowerCase()
    const partial = allItems.find(item => item.name.toLowerCase().includes(lower) || lower.includes(item.name.toLowerCase()))
    if (partial) return partial
  }
  return null
}

const getAvailableExploreTagNames = async(): Promise<string[]> => {
  const tagSet = new Set<string>(SEED_TAGS)
  const [wyTags, txTags] = await Promise.all([
    loadPlaylistTags('wy'),
    loadPlaylistTags('tx'),
  ])
  for (const info of [wyTags, txTags]) {
    if (!info) continue
    for (const item of info.hotTag ?? []) {
      if (item.name) tagSet.add(item.name)
    }
    for (const group of info.tags ?? []) {
      for (const item of group.list ?? []) {
        if (item.name) tagSet.add(item.name)
      }
    }
  }
  return Array.from(tagSet).filter(tag => getTagScore(tag) > -4)
}

const isValidRoamSong = (
  song: LX.Music.MusicInfoOnline,
  seenIds: Set<string>,
  seenFps: Set<string>,
  excludeIds?: Set<string>,
): boolean => {
  if (!song?.id || !song.name) return false
  if (excludeIds?.has(song.id)) return false
  if (seenIds.has(song.id)) return false
  const fp = getMusicFingerprint(song)
  if (fp.length > 1 && seenFps.has(fp)) return false
  if (isInHistory(song)) return false
  if (hasDislike(song)) return false
  if (getSingerMinScore(song.singer) <= -5) return false
  if (DIRTY_TITLE_RXP.test(song.name)) return false

  const durationSec = parseIntervalToSeconds(song.interval)
  if (durationSec > 0 && (durationSec < MIN_DURATION_SEC || durationSec > MAX_DURATION_SEC)) {
    return false
  }
  return true
}

const searchBySingerDirect = async(
  singer: string,
  page: number,
  source: RoamSource,
): Promise<LX.Music.MusicInfoOnline[]> => {
  const sdkSource = (musicSdk as Record<string, any>)[source]
  if (!sdkSource?.musicSearch?.search) return []
  const res = await withTimeout(sdkSource.musicSearch.search(singer, page, 30) as Promise<{ list?: any[] }>)
  if (!res?.list?.length) return []
  return res.list.map(raw => toNewMusicInfo(raw) as LX.Music.MusicInfoOnline)
}

const fetchSongsByTag = async(tagName: string): Promise<{ songs: LX.Music.MusicInfoOnline[], tag: string }> => {
  const order = shuffleArray([...PLAYLIST_SOURCES])
  for (const source of order) {
    try {
      const tagInfo = await loadPlaylistTags(source)
      let tagId = ''
      let resolvedTagName = tagName

      if (tagInfo) {
        const matched = findTagItem(tagInfo, tagName)
        if (matched) {
          tagId = String(matched.id)
          resolvedTagName = matched.name || tagName
        }
      }

      if (!tagId) {
        if (source === 'wy') {
          tagId = TAG_SYNONYMS[tagName]?.[0] ?? tagName
        } else {
          continue
        }
      }

      const sortList = getSortList(source)
      const sortId = sortList?.[0]?.id ?? (source === 'wy' ? 'hot' : '-1')
      const listPage = Math.floor(Math.random() * 3) + 1
      let listResult = await withTimeout(getSongListPage(source, tagId, sortId, listPage))
      if (!listResult?.list?.length && listPage > 1) {
        listResult = await withTimeout(getSongListPage(source, tagId, sortId, 1))
      }
      if (!listResult?.list?.length) continue

      const pickedPlaylist = pickRandom(listResult.list)
      if (!pickedPlaylist) continue

      const detail = await withTimeout(getSongListDetail(pickedPlaylist.id, source, 1))
      if (detail?.list?.length) {
        return { songs: detail.list, tag: resolvedTagName }
      }
    } catch {
      // 尝试下一个歌单源
    }
  }
  return { songs: [], tag: tagName }
}

const fetchSongsFromRandomBoard = async(preferredSource?: RoamSource): Promise<{ songs: LX.Music.MusicInfoOnline[], tag?: string }> => {
  const sources = preferredSource
    ? [preferredSource, ...shuffleArray(ROAM_SOURCES.filter(s => s !== preferredSource))]
    : shuffleArray([...ROAM_SOURCES])

  for (const source of sources) {
    try {
      const boards = await loadBoards(source)
      if (!boards.length) continue
      const board = pickRandom(boards)
      if (!board) continue

      const page = Math.floor(Math.random() * 2) + 1
      let detail = await withTimeout(getBoardListDetail(board.id, page))
      if (!detail?.list?.length && page > 1) {
        detail = await withTimeout(getBoardListDetail(board.id, 1))
      }
      if (detail?.list?.length) {
        const boardTag = SEED_TAGS.find(t => board.name.includes(t))
        return { songs: detail.list, tag: boardTag }
      }
    } catch {
      // 降级尝试下一个平台
    }
  }
  return { songs: [] }
}

const recallChannelSinger = async(quota: number): Promise<RoamCandidate[]> => {
  const positiveSingers = getPositiveSingers()
  if (!positiveSingers.length || quota <= 0) return []

  const chosenSingers: string[] = []
  const maxAttempts = Math.min(3, positiveSingers.length)
  for (let i = 0; i < maxAttempts; i++) {
    const picked = pickWeighted(positiveSingers)
    if (picked && !chosenSingers.includes(picked.name)) {
      chosenSingers.push(picked.name)
    }
  }

  const tasks = chosenSingers.map(async(singer) => {
    const sources = shuffleArray([...SINGER_SEARCH_SOURCES])
    for (const source of sources.slice(0, 2)) {
      try {
        const page = Math.floor(Math.random() * 3) + 1
        let list = await searchBySingerDirect(singer, page, source)
        if (!list.length && page > 1) {
          list = await searchBySingerDirect(singer, 1, source)
        }
        if (list.length) {
          return shuffleArray(list).map(musicInfo => ({
            musicInfo,
            meta: { channel: 'singer' as const, seedSinger: singer },
          }))
        }
      } catch {
        // 切下一源重试
      }
    }
    return [] as RoamCandidate[]
  })

  const results = await Promise.allSettled(tasks)
  const out: RoamCandidate[] = []
  for (const res of results) {
    if (res.status === 'fulfilled') out.push(...res.value)
  }
  return shuffleArray(out)
}

const recallChannelTag = async(quota: number): Promise<RoamCandidate[]> => {
  const positiveTags = getPositiveTags()
  if (!positiveTags.length || quota <= 0) return []

  const chosenTags: string[] = []
  const maxPick = Math.min(2, positiveTags.length)
  for (let i = 0; i < maxPick; i++) {
    const picked = pickWeighted(positiveTags)
    if (picked && !chosenTags.includes(picked.name)) {
      chosenTags.push(picked.name)
    }
  }

  const tasks = chosenTags.map(async(tagName) => {
    const { songs, tag } = await fetchSongsByTag(tagName)
    return shuffleArray(songs).map(musicInfo => ({
      musicInfo,
      meta: { channel: 'tag' as const, tag },
    }))
  })

  const results = await Promise.allSettled(tasks)
  const out: RoamCandidate[] = []
  for (const res of results) {
    if (res.status === 'fulfilled') out.push(...res.value)
  }
  return shuffleArray(out)
}

const recallChannelExplore = async(sourceCount = 2): Promise<RoamCandidate[]> => {
  const tasks: Array<Promise<RoamCandidate[]>> = []

  // 一路走五大平台随机榜单
  const boardSources = shuffleArray([...ROAM_SOURCES]).slice(0, Math.max(1, sourceCount))
  for (const src of boardSources) {
    tasks.push((async() => {
      const { songs, tag } = await fetchSongsFromRandomBoard(src)
      return shuffleArray(songs).map(musicInfo => ({
        musicInfo,
        meta: { channel: 'explore' as const, tag },
      }))
    })())
  }

  // 一路走未被拉黑的随机风格歌单
  tasks.push((async() => {
    const exploreTags = await getAvailableExploreTagNames()
    const randomTag = pickRandom(exploreTags.length ? exploreTags : SEED_TAGS) ?? '流行'
    const { songs, tag } = await fetchSongsByTag(randomTag)
    return shuffleArray(songs).map(musicInfo => ({
      musicInfo,
      meta: { channel: 'explore' as const, tag },
    }))
  })())

  const results = await Promise.allSettled(tasks)
  const out: RoamCandidate[] = []
  for (const res of results) {
    if (res.status === 'fulfilled') out.push(...res.value)
  }
  return shuffleArray(out)
}

const pickFromPool = (
  pool: RoamCandidate[],
  limit: number,
  result: RoamCandidate[],
  seenIds: Set<string>,
  seenFps: Set<string>,
  batchSingerCount: Map<string, number>,
  excludeIds?: Set<string>,
) => {
  let added = 0
  for (const item of pool) {
    if (added >= limit) break
    if (!isValidRoamSong(item.musicInfo, seenIds, seenFps, excludeIds)) continue

    const primarySinger = (splitSingers(item.musicInfo.singer)[0] ?? '').toLowerCase()
    if (primarySinger && (batchSingerCount.get(primarySinger) ?? 0) >= 2) continue

    seenIds.add(item.musicInfo.id)
    const fp = getMusicFingerprint(item.musicInfo)
    if (fp.length > 1) seenFps.add(fp)
    if (primarySinger) {
      batchSingerCount.set(primarySinger, (batchSingerCount.get(primarySinger) ?? 0) + 1)
    }

    result.push(item)
    added++
  }
}

export const recallBatch = async(count = 8, excludeIds?: Set<string>): Promise<RoamCandidate[]> => {
  const positiveSingers = getPositiveSingers()
  const positiveTags = getPositiveTags()
  const profile = getProfileSnapshot()

  const seenIds = new Set<string>()
  const seenFps = new Set<string>()
  const batchSingerCount = new Map<string, number>()
  const result: RoamCandidate[] = []

  const isColdProfile = positiveSingers.length < 3 && positiveTags.length < 2

  if (isColdProfile) {
    const explorePool = await recallChannelExplore(3)
    pickFromPool(explorePool, count, result, seenIds, seenFps, batchSingerCount, excludeIds)
  } else {
    const exploreRatio = profile.totalListened > 50
      ? 0.25
      : profile.totalListened > 20
        ? 0.30 - ((profile.totalListened - 20) / 30) * 0.05
        : 0.30

    const exploreQuota = Math.max(1, Math.round(count * exploreRatio))
    const exploitQuota = Math.max(1, count - exploreQuota)

    let singerQuota = positiveSingers.length ? Math.round(exploitQuota * 0.5) : 0
    let tagQuota = positiveTags.length ? exploitQuota - singerQuota : 0
    if (!positiveTags.length && positiveSingers.length) {
      singerQuota = exploitQuota
    }

    const [singerRes, tagRes, exploreRes] = await Promise.allSettled([
      singerQuota > 0 ? recallChannelSinger(singerQuota) : Promise.resolve([] as RoamCandidate[]),
      tagQuota > 0 ? recallChannelTag(tagQuota) : Promise.resolve([] as RoamCandidate[]),
      recallChannelExplore(2),
    ])

    const singerPool = singerRes.status === 'fulfilled' ? singerRes.value : []
    const tagPool = tagRes.status === 'fulfilled' ? tagRes.value : []
    const explorePool = exploreRes.status === 'fulfilled' ? exploreRes.value : []

    pickFromPool(singerPool, singerQuota, result, seenIds, seenFps, batchSingerCount, excludeIds)
    pickFromPool(tagPool, tagQuota, result, seenIds, seenFps, batchSingerCount, excludeIds)
    pickFromPool(explorePool, exploreQuota, result, seenIds, seenFps, batchSingerCount, excludeIds)

    // 某一路不足时用其他通道剩余候选补足
    if (result.length < count) {
      const leftover = shuffleArray([...singerPool, ...tagPool, ...explorePool])
      pickFromPool(leftover, count - result.length, result, seenIds, seenFps, batchSingerCount, excludeIds)
    }
  }

  // 全网兜底探索（最多补拉 2 轮）
  for (let round = 0; round < 2 && result.length < count; round++) {
    const fallbackPool = await recallChannelExplore(2)
    pickFromPool(fallbackPool, count - result.length, result, seenIds, seenFps, batchSingerCount, excludeIds)
  }

  return shuffleArray(result)
}
