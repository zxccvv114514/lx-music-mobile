export const ROAM_SOURCES = ['wy', 'tx', 'kg', 'kw', 'mg'] as const

export type RoamSource = (typeof ROAM_SOURCES)[number]

export type RoamTimeSlot = 'day' | 'evening' | 'night'

export type RoamChannel = 'singer' | 'tag' | 'explore' | 'nostalgia' | 'similar'

export type PictorialMode = 'balanced' | 'anime' | 'landscape' | 'cover'

export interface RoamProfileBucket {
  singers: Record<string, number>
  tags: Record<string, number>
}

export interface RoamProfileData {
  singers: Record<string, number>
  tags: Record<string, number>
  slots: Record<RoamTimeSlot, RoamProfileBucket>
  totalListened: number
  coldStartSyncedAt: number
  updatedAt: number
  settledCount: number
  quickSkipStreak: Record<string, number>
  snoozedUntil: Record<string, number>
}

export interface RoamHistoryData {
  ids: string[]
  fingerprints: string[]
}

export interface RoamTrackMeta {
  tag?: string
  seedSinger?: string
  seedSongName?: string
  boardName?: string
  channel: RoamChannel
  reasonText?: string
}

export interface RoamCandidate {
  musicInfo: LX.Music.MusicInfoOnline
  meta: RoamTrackMeta
}

export interface RoamStatus {
  active: boolean
  loading: boolean
  lockedTag: string | null
  lockedSeedSong: LX.Music.MusicInfoOnline | null
  autoLaunch: boolean
}

export type WeatherKind = 'rain' | 'snow' | 'night' | 'clear'

export interface RoamWeatherInfo {
  kind: WeatherKind
  label: string
  city?: string
  updatedAt: number
}

export interface RoamCommentItem {
  id: string
  text: string
  userName: string
  likedCount: number
  timeStr?: string
  location?: string
}
