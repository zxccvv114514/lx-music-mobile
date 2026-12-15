export const ROAM_SOURCES = ['wy', 'tx', 'kg', 'kw', 'mg'] as const

export type RoamSource = (typeof ROAM_SOURCES)[number]

export type RoamChannel = 'singer' | 'tag' | 'explore'

export interface RoamProfileData {
  singers: Record<string, number>
  tags: Record<string, number>
  totalListened: number
  coldStartSyncedAt: number
  updatedAt: number
  settledCount: number
}

export interface RoamHistoryData {
  ids: string[]
  fingerprints: string[]
}

export interface RoamTrackMeta {
  tag?: string
  seedSinger?: string
  channel: RoamChannel
}

export interface RoamCandidate {
  musicInfo: LX.Music.MusicInfoOnline
  meta: RoamTrackMeta
}

export interface RoamStatus {
  active: boolean
  loading: boolean
}
