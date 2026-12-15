import BackgroundTimer from 'react-native-background-timer'
import { LIST_IDS } from '@/config/constant'
import { updateSetting } from '@/core/common'
import { addListMusics, setTempList } from '@/core/list'
import { dislikeMusic, playList, playNext, stop } from '@/core/player/player'
import playerState from '@/store/player/state'
import settingState from '@/store/setting/state'
import { getListMusicSync } from '@/utils/listManage'
import { toast } from '@/utils/tools'
import {
  ensureProfileLoaded,
  getProfileSummaryText,
  getTrackMeta,
  recordHistory,
  settleTrackFeedback,
  setTrackMeta,
  syncColdStartIfNeeded,
} from './profile'
import { parseIntervalToSeconds, recallBatch } from './recall'
import { roamState, setRoamStatus, setSavedPlayMethod } from './state'

const MIN_BUFFER_AHEAD = 6
const TARGET_BUFFER_AHEAD = 12
const INITIAL_BATCH_SIZE = 8
const ERROR_SKIP_DELAY_MS = 1200
const MAX_CONSECUTIVE_ERRORS = 5

interface TrackSession {
  musicInfo: LX.Music.MusicInfo
  durationSec: number
  startedPlayingAt: number | null
  accumulatedPlayMs: number
  maxReportedProgressSec: number
  endedNaturally: boolean
  hadError: boolean
  isDisliked: boolean
  wasInLoveAtStart: boolean
  settled: boolean
}

let inited = false
let isStartingRoam = false
let refillPromise: Promise<void> | null = null
let currentSession: TrackSession | null = null
let consecutiveErrors = 0
let lastErrorCountedId: string | null = null
let errorSkipTimer: number | null = null

const unwrapMusicInfo = (info: LX.Player.PlayMusic | null): LX.Music.MusicInfo | null => {
  if (!info) return null
  return 'progress' in info ? info.metadata.musicInfo : info
}

const clearErrorSkipTimer = () => {
  if (errorSkipTimer != null) {
    BackgroundTimer.clearTimeout(errorSkipTimer)
    errorSkipTimer = null
  }
}

const getSessionPlayedSec = (session: TrackSession): number => {
  const runningMs = session.startedPlayingAt != null ? Math.max(0, Date.now() - session.startedPlayingAt) : 0
  const wallSec = (session.accumulatedPlayMs + runningMs) / 1000
  return Math.max(wallSec, session.maxReportedProgressSec)
}

const flushPlayingSegment = (session: TrackSession) => {
  if (session.startedPlayingAt != null) {
    session.accumulatedPlayMs += Math.max(0, Date.now() - session.startedPlayingAt)
    session.startedPlayingAt = null
  }
}

const isMusicInLoveList = (musicId: string): boolean => {
  return getListMusicSync(LIST_IDS.LOVE).some(m => m.id === musicId)
}

const settleSession = (session: TrackSession | null, options: { manualSkip: boolean, isReplay?: boolean }) => {
  if (!session || session.settled) return
  flushPlayingSegment(session)
  session.settled = true

  const playedSec = getSessionPlayedSec(session)
  const newlyLoved = !session.wasInLoveAtStart && isMusicInLoveList(session.musicInfo.id)

  settleTrackFeedback({
    musicInfo: session.musicInfo,
    playedSec,
    durationSec: session.durationSec,
    endedNaturally: session.endedNaturally,
    hadError: session.hadError,
    manualSkip: options.manualSkip,
    newlyLoved,
    isReplay: options.isReplay ?? false,
    isDisliked: session.isDisliked,
    meta: getTrackMeta(session.musicInfo.id),
  })
}

const createSessionForCurrentTrack = (musicInfo: LX.Music.MusicInfo): TrackSession => {
  recordHistory(musicInfo)
  return {
    musicInfo,
    durationSec: parseIntervalToSeconds(musicInfo.interval),
    startedPlayingAt: null,
    accumulatedPlayMs: 0,
    maxReportedProgressSec: 0,
    endedNaturally: false,
    hadError: false,
    isDisliked: false,
    wasInLoveAtStart: isMusicInLoveList(musicInfo.id),
    settled: false,
  }
}

const getRemainingAheadCount = (): number => {
  const tempList = getListMusicSync(LIST_IDS.TEMP)
  if (!tempList.length) return 0
  const curId = playerState.playMusicInfo.musicInfo?.id
  let idx = playerState.playInfo.playerPlayIndex
  if (curId && tempList[idx]?.id !== curId) {
    idx = tempList.findIndex(m => m.id === curId)
  }
  if (idx < 0) return tempList.length
  return Math.max(0, tempList.length - 1 - idx)
}

const ensureRoamBuffer = async() => {
  if (!roamState.active || refillPromise) return
  const remaining = getRemainingAheadCount()
  if (remaining >= MIN_BUFFER_AHEAD) return

  const task = (async() => {
    try {
      const tempList = getListMusicSync(LIST_IDS.TEMP)
      const excludeIds = new Set(tempList.map(m => m.id))
      const needCount = Math.max(INITIAL_BATCH_SIZE, TARGET_BUFFER_AHEAD - remaining)
      const candidates = await recallBatch(needCount, excludeIds)
      if (!roamState.active || playerState.playInfo.playerListId !== LIST_IDS.TEMP) return
      if (!candidates.length) return

      for (const item of candidates) {
        setTrackMeta(item.musicInfo.id, item.meta)
      }
      await addListMusics(
        LIST_IDS.TEMP,
        candidates.map(item => item.musicInfo),
        'bottom',
      )
    } catch (err) {
      console.log('[roam] refill buffer failed:', err)
    }
  })()

  refillPromise = task
  await task.finally(() => {
    if (refillPromise === task) refillPromise = null
  })
}

const restorePlayMethodIfNeeded = () => {
  if (roamState.savedPlayMethod) {
    updateSetting({ 'player.togglePlayMethod': roamState.savedPlayMethod })
    setSavedPlayMethod(null)
  }
}

export const stopRoam = (silent = false) => {
  if (!roamState.active && !roamState.loading) return
  clearErrorSkipTimer()

  if (currentSession && !currentSession.settled) {
    settleSession(currentSession, { manualSkip: false })
  }
  currentSession = null
  consecutiveErrors = 0
  lastErrorCountedId = null

  restorePlayMethodIfNeeded()
  setRoamStatus({ active: false, loading: false })

  if (!silent) {
    toast('已退出漫游 FM')
  }
}

export const startRoam = async() => {
  if (roamState.loading) return
  setRoamStatus({ loading: true })
  toast('正在开启全网漫游 FM...')

  try {
    await ensureProfileLoaded()
    await syncColdStartIfNeeded()

    const firstBatch = await recallBatch(INITIAL_BATCH_SIZE)
    if (!firstBatch.length) {
      setRoamStatus({ loading: false, active: false })
      toast('获取漫游歌曲失败，请检查网络')
      return
    }

    const curMethod = settingState.setting['player.togglePlayMethod']
    if (curMethod === 'random' || curMethod === 'singleLoop' || curMethod === 'none') {
      setSavedPlayMethod(curMethod)
      updateSetting({ 'player.togglePlayMethod': 'listLoop' })
    } else {
      setSavedPlayMethod(null)
    }

    for (const item of firstBatch) {
      setTrackMeta(item.musicInfo.id, item.meta)
    }

    clearErrorSkipTimer()
    consecutiveErrors = 0
    lastErrorCountedId = null
    currentSession = null

    isStartingRoam = true
    setRoamStatus({ active: true, loading: false })

    await setTempList('roam_fm', firstBatch.map(item => item.musicInfo))
    await playList(LIST_IDS.TEMP, 0)
  } catch (err) {
    console.log('[roam] start failed:', err)
    restorePlayMethodIfNeeded()
    setRoamStatus({ active: false, loading: false })
    toast('获取漫游歌曲失败，请检查网络')
    return
  } finally {
    isStartingRoam = false
  }

  // 后台静默补充缓冲队列至 6~12+ 首
  void ensureRoamBuffer()
}

export const toggleRoam = () => {
  if (roamState.loading) return
  if (roamState.active) {
    stopRoam(false)
  } else {
    void startRoam()
  }
}

export const dislikeCurrentRoamMusic = async() => {
  const musicInfo = unwrapMusicInfo(playerState.playMusicInfo.musicInfo)
  if (!musicInfo) return

  await ensureProfileLoaded()

  if (currentSession && currentSession.musicInfo.id === musicInfo.id) {
    currentSession.isDisliked = true
    currentSession.settled = true
    flushPlayingSegment(currentSession)
  }

  settleTrackFeedback({
    musicInfo,
    playedSec: 0,
    durationSec: 0,
    endedNaturally: false,
    hadError: false,
    manualSkip: true,
    isDisliked: true,
    meta: getTrackMeta(musicInfo.id),
  })

  toast('已减少此类推荐')
  await dislikeMusic()
}

export const showRoamProfileToast = () => {
  void ensureProfileLoaded().then(() => {
    toast(getProfileSummaryText(), 'long')
  })
}

const handlePlayStart = () => {
  if (!roamState.active || !currentSession) return
  if (currentSession.startedPlayingAt == null) {
    currentSession.startedPlayingAt = Date.now()
  }
  consecutiveErrors = 0
  lastErrorCountedId = null
  clearErrorSkipTimer()
}

const handlePlayPauseOrStop = () => {
  if (!currentSession) return
  flushPlayingSegment(currentSession)
}

const handlePlayerEnded = () => {
  if (!roamState.active || !currentSession) return
  flushPlayingSegment(currentSession)
  currentSession.endedNaturally = true
}

const handlePlayProgressChanged: typeof global.state_event.playProgressChanged = (progress) => {
  if (!roamState.active || !currentSession) return
  const activeId = playerState.playMusicInfo.musicInfo?.id
  if (!activeId || activeId !== currentSession.musicInfo.id) return

  if (progress.nowPlayTime > currentSession.maxReportedProgressSec) {
    currentSession.maxReportedProgressSec = progress.nowPlayTime
  }
  if (progress.maxPlayTime > 0 && currentSession.durationSec <= 0) {
    currentSession.durationSec = progress.maxPlayTime
  }
  if (progress.nowPlayTime >= 2) {
    consecutiveErrors = 0
    lastErrorCountedId = null
  }
}

const handleTrackError = () => {
  if (!roamState.active) return
  const musicInfo = unwrapMusicInfo(playerState.playMusicInfo.musicInfo)
  if (!musicInfo) return

  if (currentSession && currentSession.musicInfo.id === musicInfo.id) {
    currentSession.hadError = true
    flushPlayingSegment(currentSession)
  }

  const playedSec = currentSession && currentSession.musicInfo.id === musicInfo.id
    ? getSessionPlayedSec(currentSession)
    : 0

  if (playedSec < 1 && lastErrorCountedId !== musicInfo.id) {
    lastErrorCountedId = musicInfo.id
    consecutiveErrors += 1
  }

  if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
    clearErrorSkipTimer()
    stopRoam(true)
    void stop()
    toast('连续获取音源失败，请检查网络或前往「设置 -> 自定义源管理」导入并勾选音源', 'long')
    return
  }

  const erroredId = musicInfo.id
  clearErrorSkipTimer()
  errorSkipTimer = BackgroundTimer.setTimeout(() => {
    errorSkipTimer = null
    if (!roamState.active) return
    if (playerState.playMusicInfo.musicInfo?.id !== erroredId) return
    void playNext(true)
  }, ERROR_SKIP_DELAY_MS)
}

const handleMusicToggled = () => {
  clearErrorSkipTimer()

  const nextMusicInfo = unwrapMusicInfo(playerState.playMusicInfo.musicInfo)
  const nextListId = playerState.playMusicInfo.listId

  if (currentSession && !currentSession.settled) {
    const isReplay = nextMusicInfo != null && nextMusicInfo.id === currentSession.musicInfo.id
    const manualSkip = !currentSession.endedNaturally && !currentSession.hadError && !currentSession.isDisliked && !isReplay
    settleSession(currentSession, { manualSkip, isReplay })
  }

  if (!roamState.active) {
    currentSession = null
    return
  }

  if (!isStartingRoam && nextListId !== LIST_IDS.TEMP) {
    stopRoam(true)
    return
  }

  if (!nextMusicInfo) {
    currentSession = null
    return
  }

  currentSession = createSessionForCurrentTrack(nextMusicInfo)

  if (getRemainingAheadCount() <= MIN_BUFFER_AHEAD - 1) {
    void ensureRoamBuffer()
  }
}

export const initRoam = async() => {
  await ensureProfileLoaded()
  if (inited) return
  inited = true

  global.app_event.on('musicToggled', handleMusicToggled)
  global.app_event.on('play', handlePlayStart)
  global.app_event.on('playerPlaying', handlePlayStart)
  global.app_event.on('pause', handlePlayPauseOrStop)
  global.app_event.on('stop', handlePlayPauseOrStop)
  global.app_event.on('playerEnded', handlePlayerEnded)
  global.app_event.on('error', handleTrackError)
  global.app_event.on('playerError', handleTrackError)
  global.state_event.on('playProgressChanged', handlePlayProgressChanged)
}

export { useRoamStatus } from './state'
