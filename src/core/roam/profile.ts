import { LIST_IDS } from '@/config/constant'
import { getListMusics, getUserLists } from '@/core/list'
import { getData, saveData } from '@/plugins/storage'
import { debounce } from '@/utils/common'
import { notifyRoamMetaChanged } from './state'
import type {
  RoamHistoryData,
  RoamProfileBucket,
  RoamProfileData,
  RoamTimeSlot,
  RoamTrackMeta,
} from './types'

const PROFILE_STORAGE_KEY = '@roam_profile_v1'
const HISTORY_STORAGE_KEY = '@roam_history_v1'

const SINGER_MIN = -15
const SINGER_MAX = 60
const TAG_MIN = -12
const TAG_MAX = 50
const HISTORY_LIMIT = 400
const RECENT_SINGER_WINDOW = 15
const SNOOZE_DURATION_MS = 14 * 24 * 60 * 60 * 1000
const COLD_START_INTERVAL_MS = 24 * 60 * 60 * 1000
const DECAY_EVERY_N = 15
const DECAY_FACTOR = 0.97
const DECAY_PRUNE_THRESHOLD = 0.15

const SINGER_SPLIT_RXP = /[、/&,&，;；|]+/
const KANA_RXP = /[\u3040-\u309f\u30a0-\u30ff]/
const HANGUL_RXP = /[\uac00-\ud7af\u1100-\u11ff]/
const HANZI_RXP = /[\u4e00-\u9fff]/
const LATIN_ONLY_RXP = /^[a-zA-Z0-9\s\-'.,!?&()[\]:/+~·"“”‘’]+$/
const ACG_RXP = /(?:acg|动漫|动画|游戏|初音|ミク|vocaloid|东方|東方|touhou|二次元|番剧|原神|崩坏|明日方舟|洛天依|\b(?:op|ed|ost)\b)/i

const createEmptyBucket = (): RoamProfileBucket => ({
  singers: {},
  tags: {},
})

const createEmptyProfile = (): RoamProfileData => ({
  singers: {},
  tags: {},
  slots: {
    day: createEmptyBucket(),
    evening: createEmptyBucket(),
    night: createEmptyBucket(),
  },
  totalListened: 0,
  coldStartSyncedAt: 0,
  updatedAt: 0,
  settledCount: 0,
  quickSkipStreak: {},
  snoozedUntil: {},
})

const createEmptyHistory = (): RoamHistoryData => ({
  ids: [],
  fingerprints: [],
})

let profile: RoamProfileData = createEmptyProfile()
let historyData: RoamHistoryData = createEmptyHistory()
let historyIdSet = new Set<string>()
let historyFpSet = new Set<string>()
let loaded = false
let loadingPromise: Promise<void> | null = null

const recentPrimarySingers: string[] = []
const trackMetaMap = new Map<string, RoamTrackMeta>()

const clamp = (val: number, min: number, max: number) => Math.max(min, Math.min(max, val))

const roundScore = (val: number) => Math.round(val * 100) / 100

const saveProfileDebounced = debounce(() => {
  void saveData(PROFILE_STORAGE_KEY, profile).catch(() => {})
}, 1500)

const saveHistoryDebounced = debounce(() => {
  void saveData(HISTORY_STORAGE_KEY, historyData).catch(() => {})
}, 1500)

export const getCurrentTimeSlot = (date = new Date()): RoamTimeSlot => {
  const hour = date.getHours()
  if (hour >= 6 && hour < 18) return 'day'
  if (hour >= 18 && hour < 23) return 'evening'
  return 'night'
}

export const getTimeSlotLabel = (slot: RoamTimeSlot = getCurrentTimeSlot()): string => {
  switch (slot) {
    case 'day': return '白天档'
    case 'evening': return '傍晚档'
    case 'night': return '深夜档'
  }
}

export const splitSingers = (rawSinger?: string | null): string[] => {
  if (!rawSinger || typeof rawSinger !== 'string') return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const part of rawSinger.split(SINGER_SPLIT_RXP)) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(trimmed)
  }
  return result
}

export const getPrimarySingerKey = (rawSinger?: string | null): string => {
  const first = splitSingers(rawSinger)[0] ?? rawSinger ?? ''
  return first.trim().toLowerCase().replace(/\s+/g, '')
}

export const getMusicFingerprint = (musicInfo: Pick<LX.Music.MusicInfo, 'name' | 'singer'>): string => {
  const nameNorm = (musicInfo.name ?? '').toLowerCase().replace(/\s+/g, '')
  const primarySinger = getPrimarySingerKey(musicInfo.singer)
  return `${nameNorm}|${primarySinger}`
}

export const inferMusicTags = (musicInfo: Pick<LX.Music.MusicInfo, 'name' | 'singer' | 'meta'>): string[] => {
  const tags: string[] = []
  const name = musicInfo.name ?? ''
  const singer = musicInfo.singer ?? ''
  const albumName = musicInfo.meta?.albumName ?? ''
  const mainText = `${name} ${singer}`

  if (KANA_RXP.test(mainText)) {
    tags.push('日语')
  } else if (HANGUL_RXP.test(mainText)) {
    tags.push('韩语')
  } else if (HANZI_RXP.test(mainText)) {
    tags.push('华语')
  } else if (/[a-zA-Z]/.test(name) && LATIN_ONLY_RXP.test(name)) {
    tags.push('欧美')
  }

  if (ACG_RXP.test(`${name} ${albumName} ${singer}`)) {
    tags.push('ACG')
  }

  return tags
}

export const formatTrackReasonText = (meta?: RoamTrackMeta): string => {
  if (!meta) return '📻 全网漫游 FM'
  if (meta.reasonText) return meta.reasonText
  switch (meta.channel) {
    case 'nostalgia':
      return '💖 红心回味'
    case 'similar': {
      const songTitle = meta.seedSongName
        ? (meta.seedSongName.length > 10 ? `${meta.seedSongName.slice(0, 10)}…` : meta.seedSongName)
        : ''
      return songTitle ? `🔗 相似追推 · 源自《${songTitle}》` : '🔗 相似追推'
    }
    case 'singer':
      return meta.seedSinger ? `🎯 偏爱歌手 · ${meta.seedSinger}` : '🎯 偏爱歌手'
    case 'tag':
      return meta.tag ? `🎯 口味命中 · ${meta.tag}` : '🎯 口味命中'
    case 'explore':
      if (meta.boardName) return `🎲 全网探索 · ${meta.boardName}`
      if (meta.tag) return `🎲 全网探索 · ${meta.tag}`
      return '🎲 全网探索'
  }
}

export const setTrackMeta = (musicId: string, meta: RoamTrackMeta) => {
  const normalized: RoamTrackMeta = {
    ...meta,
    reasonText: formatTrackReasonText(meta),
  }
  trackMetaMap.set(musicId, normalized)
  if (trackMetaMap.size > 500) {
    const firstKey = trackMetaMap.keys().next().value
    if (firstKey) trackMetaMap.delete(firstKey)
  }
  notifyRoamMetaChanged()
}

export const getTrackMeta = (musicId: string): RoamTrackMeta | undefined => {
  return trackMetaMap.get(musicId)
}

export const recordRecentSinger = (rawSinger?: string | null) => {
  const key = getPrimarySingerKey(rawSinger)
  if (!key) return
  recentPrimarySingers.push(key)
  while (recentPrimarySingers.length > RECENT_SINGER_WINDOW) {
    recentPrimarySingers.shift()
  }
}

export const isSingerInCooldown = (rawSinger?: string | null): boolean => {
  const key = getPrimarySingerKey(rawSinger)
  if (!key) return false
  return recentPrimarySingers.includes(key)
}

export const isSnoozed = (musicInfo: Pick<LX.Music.MusicInfo, 'id' | 'name' | 'singer'>): boolean => {
  const now = Date.now()
  if (musicInfo.id && (profile.snoozedUntil[musicInfo.id] ?? 0) > now) return true
  const fp = getMusicFingerprint(musicInfo)
  if (fp.length > 1 && (profile.snoozedUntil[fp] ?? 0) > now) return true
  return false
}

const normalizeBucket = (raw?: Partial<RoamProfileBucket>): RoamProfileBucket => ({
  singers: raw?.singers && typeof raw.singers === 'object' ? { ...raw.singers } : {},
  tags: raw?.tags && typeof raw.tags === 'object' ? { ...raw.tags } : {},
})

export const ensureProfileLoaded = async() => {
  if (loaded) return
  if (loadingPromise) return loadingPromise
  loadingPromise = (async() => {
    try {
      const [savedProfile, savedHistory] = await Promise.all([
        getData<Partial<RoamProfileData>>(PROFILE_STORAGE_KEY).catch(() => null),
        getData<Partial<RoamHistoryData>>(HISTORY_STORAGE_KEY).catch(() => null),
      ])
      if (savedProfile && typeof savedProfile === 'object') {
        const now = Date.now()
        const rawSnoozed = savedProfile.snoozedUntil && typeof savedProfile.snoozedUntil === 'object'
          ? savedProfile.snoozedUntil
          : {}
        const activeSnoozed: Record<string, number> = {}
        for (const [k, ts] of Object.entries(rawSnoozed)) {
          if (typeof ts === 'number' && ts > now) activeSnoozed[k] = ts
        }

        profile = {
          singers: savedProfile.singers && typeof savedProfile.singers === 'object' ? { ...savedProfile.singers } : {},
          tags: savedProfile.tags && typeof savedProfile.tags === 'object' ? { ...savedProfile.tags } : {},
          slots: {
            day: normalizeBucket(savedProfile.slots?.day),
            evening: normalizeBucket(savedProfile.slots?.evening),
            night: normalizeBucket(savedProfile.slots?.night),
          },
          totalListened: typeof savedProfile.totalListened === 'number' ? savedProfile.totalListened : 0,
          coldStartSyncedAt: typeof savedProfile.coldStartSyncedAt === 'number' ? savedProfile.coldStartSyncedAt : 0,
          updatedAt: typeof savedProfile.updatedAt === 'number' ? savedProfile.updatedAt : 0,
          settledCount: typeof savedProfile.settledCount === 'number' ? savedProfile.settledCount : 0,
          quickSkipStreak: savedProfile.quickSkipStreak && typeof savedProfile.quickSkipStreak === 'object'
            ? { ...savedProfile.quickSkipStreak }
            : {},
          snoozedUntil: activeSnoozed,
        }
      }
      if (savedHistory && typeof savedHistory === 'object') {
        const ids = Array.isArray(savedHistory.ids) ? savedHistory.ids.slice(-HISTORY_LIMIT) : []
        const fingerprints = Array.isArray(savedHistory.fingerprints) ? savedHistory.fingerprints.slice(-HISTORY_LIMIT) : []
        historyData = { ids, fingerprints }
        historyIdSet = new Set(ids)
        historyFpSet = new Set(fingerprints)
      }
    } finally {
      loaded = true
      loadingPromise = null
    }
  })()
  return loadingPromise
}

export const isInHistory = (musicInfo: Pick<LX.Music.MusicInfo, 'id' | 'name' | 'singer'>): boolean => {
  if (historyIdSet.has(musicInfo.id)) return true
  const fp = getMusicFingerprint(musicInfo)
  return fp.length > 1 && historyFpSet.has(fp)
}

export const recordHistory = (musicInfo: Pick<LX.Music.MusicInfo, 'id' | 'name' | 'singer'>) => {
  let dirty = false
  if (musicInfo.id && !historyIdSet.has(musicInfo.id)) {
    historyData.ids.push(musicInfo.id)
    historyIdSet.add(musicInfo.id)
    while (historyData.ids.length > HISTORY_LIMIT) {
      const removed = historyData.ids.shift()
      if (removed) historyIdSet.delete(removed)
    }
    dirty = true
  }
  const fp = getMusicFingerprint(musicInfo)
  if (fp.length > 1 && !historyFpSet.has(fp)) {
    historyData.fingerprints.push(fp)
    historyFpSet.add(fp)
    while (historyData.fingerprints.length > HISTORY_LIMIT) {
      const removed = historyData.fingerprints.shift()
      if (removed) historyFpSet.delete(removed)
    }
    dirty = true
  }
  if (dirty) saveHistoryDebounced()
}

const getBlendedScore = (globalMap: Record<string, number>, slotMap: Record<string, number>, key: string): number => {
  const slotScore = slotMap[key] ?? 0
  const globalScore = globalMap[key] ?? 0
  return roundScore(slotScore * 0.65 + globalScore * 0.35)
}

export const getPositiveSingers = (slot: RoamTimeSlot = getCurrentTimeSlot()): Array<{ name: string, weight: number }> => {
  const slotSingers = profile.slots[slot].singers
  const keys = new Set([...Object.keys(profile.singers), ...Object.keys(slotSingers)])
  const list: Array<{ name: string, weight: number }> = []
  for (const name of keys) {
    const weight = getBlendedScore(profile.singers, slotSingers, name)
    if (weight > 0) list.push({ name, weight })
  }
  return list.sort((a, b) => b.weight - a.weight)
}

export const getPositiveTags = (slot: RoamTimeSlot = getCurrentTimeSlot()): Array<{ name: string, weight: number }> => {
  const slotTags = profile.slots[slot].tags
  const keys = new Set([...Object.keys(profile.tags), ...Object.keys(slotTags)])
  const list: Array<{ name: string, weight: number }> = []
  for (const name of keys) {
    const weight = getBlendedScore(profile.tags, slotTags, name)
    if (weight > 0) list.push({ name, weight })
  }
  return list.sort((a, b) => b.weight - a.weight)
}

export const getSingerMinScore = (rawSinger?: string | null, slot: RoamTimeSlot = getCurrentTimeSlot()): number => {
  const singers = splitSingers(rawSinger)
  if (!singers.length) return 0
  const slotSingers = profile.slots[slot].singers
  let minScore = Infinity
  for (const s of singers) {
    const blended = getBlendedScore(profile.singers, slotSingers, s)
    const rawGlobal = profile.singers[s] ?? 0
    const score = Math.min(blended, rawGlobal)
    if (score < minScore) minScore = score
  }
  return minScore === Infinity ? 0 : minScore
}

export const getTagScore = (tag: string, slot: RoamTimeSlot = getCurrentTimeSlot()): number => {
  return getBlendedScore(profile.tags, profile.slots[slot].tags, tag)
}

export const getProfileSnapshot = (): RoamProfileData => profile

export const syncColdStartIfNeeded = async(force = false) => {
  await ensureProfileLoaded()

  const now = Date.now()
  const positiveSingerCount = Object.values(profile.singers).filter(v => v > 0).length
  const shouldSync = force ||
    profile.coldStartSyncedAt === 0 ||
    (positiveSingerCount < 5 && now - profile.coldStartSyncedAt > COLD_START_INTERVAL_MS)

  if (!shouldSync) return

  const isFirstSync = profile.coldStartSyncedAt === 0

  try {
    const [loveList, defaultList, userLists] = await Promise.all([
      getListMusics(LIST_IDS.LOVE).catch(() => [] as LX.Music.MusicInfo[]),
      getListMusics(LIST_IDS.DEFAULT).catch(() => [] as LX.Music.MusicInfo[]),
      getUserLists().catch(() => [] as LX.List.UserListInfo[]),
    ])

    const userMusicLists = await Promise.all(
      userLists.map(async u => getListMusics(u.id).catch(() => [] as LX.Music.MusicInfo[])),
    )

    const loveSingerBonus: Record<string, number> = {}
    const normalSingerBonus: Record<string, number> = {}
    const tagBonus: Record<string, number> = {}

    for (const song of loveList) {
      for (const singer of splitSingers(song.singer)) {
        loveSingerBonus[singer] = Math.min(16, (loveSingerBonus[singer] ?? 0) + 4)
      }
      for (const tag of inferMusicTags(song)) {
        tagBonus[tag] = Math.min(14, (tagBonus[tag] ?? 0) + 1.2)
      }
    }

    const normalSongs: LX.Music.MusicInfo[] = [...defaultList]
    for (const list of userMusicLists) {
      for (const song of list) normalSongs.push(song)
    }

    for (const song of normalSongs) {
      for (const singer of splitSingers(song.singer)) {
        normalSingerBonus[singer] = Math.min(10, (normalSingerBonus[singer] ?? 0) + 2)
      }
      for (const tag of inferMusicTags(song)) {
        tagBonus[tag] = Math.min(14, (tagBonus[tag] ?? 0) + 0.6)
      }
    }

    const allSingers = new Set([...Object.keys(loveSingerBonus), ...Object.keys(normalSingerBonus)])
    for (const singer of allSingers) {
      const bonus = (loveSingerBonus[singer] ?? 0) + (normalSingerBonus[singer] ?? 0)
      if (bonus <= 0) continue
      const current = profile.singers[singer] ?? 0
      const next = isFirstSync
        ? clamp(current + bonus, SINGER_MIN, SINGER_MAX)
        : clamp(Math.max(current, bonus), SINGER_MIN, SINGER_MAX)
      profile.singers[singer] = roundScore(next)
    }

    for (const [tag, bonus] of Object.entries(tagBonus)) {
      if (bonus <= 0) continue
      const current = profile.tags[tag] ?? 0
      const next = isFirstSync
        ? clamp(current + bonus, TAG_MIN, TAG_MAX)
        : clamp(Math.max(current, bonus), TAG_MIN, TAG_MAX)
      profile.tags[tag] = roundScore(next)
    }

    profile.coldStartSyncedAt = now
    profile.updatedAt = now
    saveProfileDebounced()
  } catch (err) {
    console.log('[roam] cold start sync failed:', err)
  }
}

const applyDelta = (
  map: Record<string, number>,
  keys: string[],
  delta: number,
  min: number,
  max: number,
) => {
  if (!delta || !keys.length) return
  for (const key of keys) {
    if (!key) continue
    const next = roundScore(clamp((map[key] ?? 0) + delta, min, max))
    map[key] = next
  }
}

const applyBucketDecay = (bucket: RoamProfileBucket) => {
  for (const [key, val] of Object.entries(bucket.singers)) {
    const decayed = roundScore(val * DECAY_FACTOR)
    if (Math.abs(decayed) < DECAY_PRUNE_THRESHOLD) {
      delete bucket.singers[key]
    } else {
      bucket.singers[key] = decayed
    }
  }
  for (const [key, val] of Object.entries(bucket.tags)) {
    const decayed = roundScore(val * DECAY_FACTOR)
    if (Math.abs(decayed) < DECAY_PRUNE_THRESHOLD) {
      delete bucket.tags[key]
    } else {
      bucket.tags[key] = decayed
    }
  }
}

const applyTimeDecay = () => {
  applyBucketDecay(profile)
  applyBucketDecay(profile.slots.day)
  applyBucketDecay(profile.slots.evening)
  applyBucketDecay(profile.slots.night)
}

export const applyHighPositiveLoveBonus = (musicInfo: LX.Music.MusicInfo, meta?: RoamTrackMeta) => {
  const singers = splitSingers(musicInfo.singer)
  const tagSet = new Set<string>(inferMusicTags(musicInfo))
  if (meta?.tag) tagSet.add(meta.tag)
  const tags = Array.from(tagSet)
  const slot = getCurrentTimeSlot()

  applyDelta(profile.slots[slot].singers, singers, 6.0 * 0.7, SINGER_MIN, SINGER_MAX)
  applyDelta(profile.singers, singers, 6.0 * 0.3, SINGER_MIN, SINGER_MAX)
  applyDelta(profile.slots[slot].tags, tags, 4.0 * 0.7, TAG_MIN, TAG_MAX)
  applyDelta(profile.tags, tags, 4.0 * 0.3, TAG_MIN, TAG_MAX)

  const fp = getMusicFingerprint(musicInfo)
  delete profile.quickSkipStreak[musicInfo.id]
  if (fp.length > 1) delete profile.quickSkipStreak[fp]

  profile.updatedAt = Date.now()
  saveProfileDebounced()
}

export interface FeedbackSettlementParams {
  musicInfo: LX.Music.MusicInfo
  playedSec: number
  durationSec: number
  endedNaturally: boolean
  hadError: boolean
  manualSkip: boolean
  newlyLoved?: boolean
  isReplay?: boolean
  isDisliked?: boolean
  meta?: RoamTrackMeta
}

export const settleTrackFeedback = (params: FeedbackSettlementParams) => {
  const {
    musicInfo,
    playedSec,
    durationSec,
    endedNaturally,
    hadError,
    manualSkip,
    newlyLoved = false,
    isReplay = false,
    isDisliked = false,
    meta,
  } = params

  // 播放报错且实际播放时长 < 5s 时豁免扣分
  if (hadError && playedSec < 5) return

  const singers = splitSingers(musicInfo.singer)
  const tagSet = new Set<string>(inferMusicTags(musicInfo))
  if (meta?.tag) tagSet.add(meta.tag)
  const tags = Array.from(tagSet)
  const fp = getMusicFingerprint(musicInfo)
  const now = Date.now()

  let singerDelta = 0
  let tagDelta = 0

  if (isDisliked) {
    singerDelta = -8.0
    tagDelta = -3.5
    recordHistory(musicInfo)
    delete profile.quickSkipStreak[musicInfo.id]
    if (fp.length > 1) delete profile.quickSkipStreak[fp]
  } else {
    const ratio = durationSec > 0 ? playedSec / durationSec : 0
    if (endedNaturally || (durationSec > 0 && ratio >= 0.85)) {
      singerDelta = 3.2
      tagDelta = 2.5
      profile.totalListened += 1
      delete profile.quickSkipStreak[musicInfo.id]
      if (fp.length > 1) delete profile.quickSkipStreak[fp]
    } else if ((durationSec > 0 && ratio >= 0.5) || playedSec >= 90) {
      singerDelta = 1.8
      tagDelta = 1.5
      delete profile.quickSkipStreak[musicInfo.id]
      if (fp.length > 1) delete profile.quickSkipStreak[fp]
    } else if (manualSkip && playedSec < 15) {
      singerDelta = -3.0
      tagDelta = -2.0
      // 连续秒切累计，达 2 次进入 14 天冷静期
      const streakKey = fp.length > 1 ? fp : musicInfo.id
      const nextStreak = (profile.quickSkipStreak[streakKey] ?? 0) + 1
      if (nextStreak >= 2) {
        const until = now + SNOOZE_DURATION_MS
        if (musicInfo.id) profile.snoozedUntil[musicInfo.id] = until
        if (fp.length > 1) profile.snoozedUntil[fp] = until
        delete profile.quickSkipStreak[streakKey]
      } else {
        profile.quickSkipStreak[streakKey] = nextStreak
      }
    } else if (playedSec >= 15 && playedSec < 75 && (durationSec <= 0 || ratio < 0.45)) {
      singerDelta = -0.4
      tagDelta = -0.3
    }

    if (newlyLoved || isReplay) {
      singerDelta += 6.0
      tagDelta += 4.0
      delete profile.quickSkipStreak[musicInfo.id]
      if (fp.length > 1) delete profile.quickSkipStreak[fp]
    }
  }

  // 70% 记入当前时段子画像，30% 记入全局基础画像
  const slot = getCurrentTimeSlot()
  applyDelta(profile.slots[slot].singers, singers, singerDelta * 0.7, SINGER_MIN, SINGER_MAX)
  applyDelta(profile.singers, singers, singerDelta * 0.3, SINGER_MIN, SINGER_MAX)
  applyDelta(profile.slots[slot].tags, tags, tagDelta * 0.7, TAG_MIN, TAG_MAX)
  applyDelta(profile.tags, tags, tagDelta * 0.3, TAG_MIN, TAG_MAX)

  profile.settledCount = (profile.settledCount ?? 0) + 1
  if (profile.settledCount % DECAY_EVERY_N === 0) {
    applyTimeDecay()
  }

  profile.updatedAt = now
  saveProfileDebounced()
}

export const getProfileSummaryText = (): string => {
  const slot = getCurrentTimeSlot()
  const slotLabel = getTimeSlotLabel(slot)
  const topSingers = getPositiveSingers(slot).slice(0, 3).map(s => s.name)
  const topTags = getPositiveTags(slot).slice(0, 3).map(t => t.name)

  if (!topSingers.length && !topTags.length) {
    return `🎲 [${slotLabel}] 漫游探索中，多听几首我就能摸清你的口味啦`
  }

  const singerStr = topSingers.length ? topSingers.join('、') : '探索中'
  const tagStr = topTags.length ? topTags.join('、') : '探索中'
  return `🎯 [${slotLabel}] 已学习 ${profile.totalListened} 首 | 偏爱歌手: ${singerStr} | 偏爱风格: ${tagStr}`
}
