import { getListDetail as getSongListDetail } from '@/core/songlist'
import { formatPlayTime, sizeFormate, toNewMusicInfo } from '@/utils'
import musicSdk from '@/utils/musicSdk'
import { weapi } from '@/utils/musicSdk/wy/utils/crypto'
import { httpFetch } from '@/utils/request'
import { formatTrackReasonText, inferMusicTags, splitSingers } from './profile'
import type { RoamCandidate } from './types'

const SIMI_TIMEOUT_MS = 7000

const WY_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/116.0.0.0 Safari/537.36',
  origin: 'https://music.163.com',
  referer: 'https://music.163.com/',
}

const withTimeout = async<T>(promise: Promise<T>, ms = SIMI_TIMEOUT_MS): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('similar request timeout'))
    }, ms)
  })
  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const convertWyRawSong = (item: any): LX.Music.MusicInfoOnline | null => {
  if (!item?.id || !item?.name) return null
  const types: Array<{ type: LX.Quality, size: string | null }> = []
  const _types: Partial<Record<LX.Quality, { size: string | null }>> = {}

  const pushQuality = (type: LX.Quality, size: string | null) => {
    if (_types[type]) return
    types.push({ type, size })
    _types[type] = { size }
  }

  if (item.lMusic?.size) pushQuality('128k', sizeFormate(Number(item.lMusic.size)))
  else pushQuality('128k', null)
  if (item.hMusic?.size) pushQuality('320k', sizeFormate(Number(item.hMusic.size)))
  if (item.sqMusic?.size) pushQuality('flac', sizeFormate(Number(item.sqMusic.size)))
  if (item.hrMusic?.size) pushQuality('flac24bit', sizeFormate(Number(item.hrMusic.size)))

  const singers = Array.isArray(item.artists)
    ? item.artists.map((a: any) => a?.name).filter(Boolean).join('、')
    : Array.isArray(item.ar)
      ? item.ar.map((a: any) => a?.name).filter(Boolean).join('、')
      : ''

  const album = item.album ?? item.al ?? {}
  const dt = item.duration ?? item.dt ?? 0

  return toNewMusicInfo({
    singer: singers,
    name: item.name,
    albumName: album.name ?? '',
    albumId: album.id ?? '',
    source: 'wy',
    interval: dt > 0 ? formatPlayTime(dt / 1000) : null,
    songmid: item.id,
    img: album.picUrl ?? '',
    types,
    _types,
    typeUrl: {},
  }) as LX.Music.MusicInfoOnline
}

export const resolveWySongId = async(musicInfo: LX.Music.MusicInfo): Promise<string | null> => {
  if (musicInfo.source === 'wy' && musicInfo.meta?.songId != null) {
    return String(musicInfo.meta.songId)
  }
  const wySearch = (musicSdk as Record<string, any>).wy?.musicSearch?.search
  if (!wySearch) return null
  const primarySinger = splitSingers(musicInfo.singer)[0] ?? ''
  const keyword = `${musicInfo.name} ${primarySinger}`.trim()
  if (!keyword) return null

  try {
    const res = await withTimeout(wySearch(keyword, 1, 5) as Promise<{ list?: any[] }>, 6000)
    const list = res?.list ?? []
    if (!list.length) return null
    const targetName = musicInfo.name.toLowerCase().replace(/\s+/g, '')
    const matched = list.find((item: any) =>
      String(item?.name ?? '').toLowerCase().replace(/\s+/g, '') === targetName,
    ) ?? list[0]
    return matched?.songmid != null ? String(matched.songmid) : null
  } catch {
    return null
  }
}

const fetchWySimiSongs = async(wySongId: string): Promise<LX.Music.MusicInfoOnline[]> => {
  const req = httpFetch('https://music.163.com/weapi/v1/discovery/simiSong', {
    method: 'post',
    headers: WY_HEADERS,
    form: weapi({
      songid: wySongId,
      limit: 10,
      offset: 0,
    }),
  })
  const { statusCode, body } = await withTimeout(req.promise as Promise<{ statusCode: number, body: any }>)
  if (statusCode !== 200 || body?.code !== 200 || !Array.isArray(body?.songs)) return []
  const list: LX.Music.MusicInfoOnline[] = []
  for (const raw of body.songs) {
    const converted = convertWyRawSong(raw)
    if (converted) list.push(converted)
  }
  return list
}

const fetchWySimiPlaylistSongs = async(wySongId: string): Promise<LX.Music.MusicInfoOnline[]> => {
  const req = httpFetch('https://music.163.com/weapi/discovery/simiPlaylist', {
    method: 'post',
    headers: WY_HEADERS,
    form: weapi({
      songid: wySongId,
      limit: 5,
      offset: 0,
    }),
  })
  const { statusCode, body } = await withTimeout(req.promise as Promise<{ statusCode: number, body: any }>)
  if (statusCode !== 200 || body?.code !== 200 || !Array.isArray(body?.playlists) || !body.playlists.length) {
    return []
  }
  const picked = body.playlists[Math.floor(Math.random() * Math.min(3, Number(body.playlists.length)))]
  if (!picked?.id) return []
  const detail = await withTimeout(getSongListDetail(String(picked.id), 'wy', 1))
  return detail?.list ?? []
}

const fetchTxRelatedPlaylistSongs = async(musicInfo: LX.Music.MusicInfo): Promise<LX.Music.MusicInfoOnline[]> => {
  const txSearch = (musicSdk as Record<string, any>).tx?.songList?.search
  if (!txSearch) return []
  const primarySinger = splitSingers(musicInfo.singer)[0] ?? ''
  const query = primarySinger || musicInfo.name
  if (!query) return []

  const res = await withTimeout(txSearch(query, 1, 5) as Promise<{ list?: Array<{ id: string }> }>)
  if (!res?.list?.length) return []
  const picked = res.list[Math.floor(Math.random() * Math.min(3, res.list.length))]
  if (!picked?.id) return []
  const detail = await withTimeout(getSongListDetail(String(picked.id), 'tx', 1))
  return detail?.list ?? []
}

export const fetchSimilarRawSongs = async(seedMusic: LX.Music.MusicInfo): Promise<LX.Music.MusicInfoOnline[]> => {
  try {
    const wySongId = await resolveWySongId(seedMusic)
    if (wySongId) {
      const simiSongs = await fetchWySimiSongs(wySongId).catch(() => [] as LX.Music.MusicInfoOnline[])
      if (simiSongs.length) return simiSongs

      const simiPlaylistSongs = await fetchWySimiPlaylistSongs(wySongId).catch(() => [] as LX.Music.MusicInfoOnline[])
      if (simiPlaylistSongs.length) return simiPlaylistSongs
    }
  } catch {
    // 降级 QQ 音乐相关歌单
  }

  try {
    return await fetchTxRelatedPlaylistSongs(seedMusic)
  } catch {
    return []
  }
}

export const buildSimilarCandidates = (
  seedMusic: LX.Music.MusicInfo,
  songs: LX.Music.MusicInfoOnline[],
): RoamCandidate[] => {
  const seedSinger = splitSingers(seedMusic.singer)[0]
  const inferredTag = inferMusicTags(seedMusic)[0]
  return songs
    .filter(s => s.id !== seedMusic.id)
    .map(musicInfo => {
      const meta = {
        channel: 'similar' as const,
        seedSongName: seedMusic.name,
        seedSinger,
        tag: inferredTag,
      }
      return {
        musicInfo,
        meta: {
          ...meta,
          reasonText: formatTrackReasonText(meta),
        },
      }
    })
}
