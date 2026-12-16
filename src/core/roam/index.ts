import BackgroundTimer from 'react-native-background-timer'
import { LIST_IDS } from '@/config/constant'
import { updateSetting } from '@/core/common'
import { addListMusics, getListMusics, overwriteListMusics, setTempList } from '@/core/list'
import { updatePlayIndex } from '@/core/player/playInfo'
import { dislikeMusic, play, playList, playNext, stop } from '@/core/player/player'
import { getData, saveData } from '@/plugins/storage'
import playerState from '@/store/player/state'
import settingState from '@/store/setting/state'
import { getPlayInfo } from '@/utils/data'
import { getListMusicSync } from '@/utils/listManage'
import { toast } from '@/utils/tools'
import { initAudioFade } from './audioFade'
import {
  cancelRoamPreload,
  preloadSingleTrack,
  schedulePreloadNextTwo,
  setPreloaderDeadLinkCallback,
} from './preloader'
import {
  applyHighPositiveLoveBonus,
  ensureProfileLoaded,
  getProfileSummaryText,
  getTrackMeta,
  inferMusicTags,
  recordHistory,
  recordRecentSinger,
  settleTrackFeedback,
  setTrackMeta,
  syncColdStartIfNeeded,
} from './profile'
import { parseIntervalToSeconds, recallBatch, recallSimilarBatch } from './recall'
import { roamState, setRoamStatus, setSavedPlayMethod } from './state'

const AUTO_LAUNCH_STORAGE_KEY = '@roam_auto_launch_v2'
const USER_API_WAIT_TIMEOUT_MS = 3000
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
  loveBonusApplied: boolean
  similarPursuitTriggered: boolean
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

const waitForUserApiReady = async(timeoutMs = USER_API_WAIT_TIMEOUT_MS): Promise<void> => {
  if (global.lx.apiInitPromise[1]) return
  await new Promise<void>((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      if (timer != null) BackgroundTimer.clearTimeout(timer)
      resolve()
    }
    const timer = BackgroundTimer.setTimeout(finish, timeoutMs)
    void global.lx.apiInitPromise[0].then(finish).catch(finish)
  })
}

const insertSongsAfterCurrent = async(songs: LX.Music.MusicInfoOnline[], preloadFirst = true) => {
  if (!songs.length || !roamState.active) return
  if (playerState.playInfo.playerListId !== LIST_IDS.TEMP) return

  const tempList = [...getListMusicSync(LIST_IDS.TEMP)]
  const curId = playerState.playMusicInfo.musicInfo?.id
  let idx = playerState.playInfo.playerPlayIndex
  if (curId && tempList[idx]?.id !== curId) {
    idx = tempList.findIndex(m => m.id === curId)
  }
  const existingIds = new Set(tempList.map(m => m.id))
  const uniqueSongs = songs.filter(s => !existingIds.has(s.id))
  if (!uniqueSongs.length) return

  const insertPos = idx >= 0 ? idx + 1 : tempList.length
  const nextList = [
    ...tempList.slice(0, insertPos),
    ...uniqueSongs,
    ...tempList.slice(insertPos),
  ]
  await overwriteListMusics(LIST_IDS.TEMP, nextList)
  updatePlayIndex()

  if (preloadFirst && uniqueSongs[0]) {
    void preloadSingleTrack(uniqueSongs[0])
  }
}

const mixSimilarIntoBuffer = async(seedMusic: LX.Music.MusicInfo, count = 2, jumpToNext = false) => {
  if (!roamState.active) return
  try {
    const tempList = getListMusicSync(LIST_IDS.TEMP)
    const excludeIds = new Set(tempList.map(m => m.id))
    const similarCandidates = await recallSimilarBatch(seedMusic, count, excludeIds)
    if (!similarCandidates.length || !roamState.active) return

    for (const item of similarCandidates) {
      setTrackMeta(item.musicInfo.id, item.meta)
    }

    if (jumpToNext) {
      await insertSongsAfterCurrent(similarCandidates.map(c => c.musicInfo), true)
    } else {
      await addListMusics(LIST_IDS.TEMP, similarCandidates.map(c => c.musicInfo), 'bottom')
    }
  } catch (err) {
    console.log('[roam] similar recall failed:', err)
  }
}

const settleSession = (session: TrackSession | null, options: { manualSkip: boolean, isReplay?: boolean }) => {
  if (!session || session.settled) return
  flushPlayingSegment(session)
  session.settled = true

  const playedSec = getSessionPlayedSec(session)
  const newlyLoved = !session.wasInLoveAtStart && !session.loveBonusApplied && isMusicInLoveList(session.musicInfo.id)
  const ratio = session.durationSec > 0 ? playedSec / session.durationSec : 0
  const finishedWell = session.endedNaturally || (session.durationSec > 0 && ratio >= 0.85)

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

  // 完整听完时后台顺藤摸瓜拉取 1~2 首相似单曲混入漫游池
  if (finishedWell && !session.isDisliked && !session.hadError && roamState.active) {
    void mixSimilarIntoBuffer(session.musicInfo, 2, false)
  }
}

const createSessionForCurrentTrack = (musicInfo: LX.Music.MusicInfo): TrackSession => {
  recordHistory(musicInfo)
  recordRecentSinger(musicInfo.singer)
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
    loveBonusApplied: false,
    similarPursuitTriggered: false,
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
      const candidates = await recallBatch(needCount, {
        excludeIds,
        lockedTag: roamState.lockedTag,
        lockedSeedSong: roamState.lockedSeedSong,
      })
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

const switchPlayMethodForRoam = () => {
  const curMethod = settingState.setting['player.togglePlayMethod']
  if (curMethod === 'random' || curMethod === 'singleLoop' || curMethod === 'none') {
    setSavedPlayMethod(curMethod)
    updateSetting({ 'player.togglePlayMethod': 'listLoop' })
  } else {
    setSavedPlayMethod(null)
  }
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
  cancelRoamPreload()

  if (currentSession && !currentSession.settled) {
    settleSession(currentSession, { manualSkip: false })
  }
  currentSession = null
  consecutiveErrors = 0
  lastErrorCountedId = null

  restorePlayMethodIfNeeded()
  setRoamStatus({
    active: false,
    loading: false,
    lockedTag: null,
    lockedSeedSong: null,
  })

  if (!silent) {
    toast('已退出漫游 FM')
  }
}

export const startRoam = async(silentStartToast = false): Promise<boolean> => {
  if (roamState.loading) return false
  setRoamStatus({ loading: true })
  if (!silentStartToast) toast('正在开启全网漫游 FM...')

  try {
    await ensureProfileLoaded()
    await syncColdStartIfNeeded()
    await waitForUserApiReady()

    const firstBatch = await recallBatch(INITIAL_BATCH_SIZE, {
      lockedTag: roamState.lockedTag,
      lockedSeedSong: roamState.lockedSeedSong,
    })
    if (!firstBatch.length) {
      setRoamStatus({ loading: false, active: false })
      toast('获取漫游歌曲失败，请检查网络')
      return false
    }

    switchPlayMethodForRoam()

    for (const item of firstBatch) {
      setTrackMeta(item.musicInfo.id, item.meta)
    }

    clearErrorSkipTimer()
    cancelRoamPreload()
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
    return false
  } finally {
    isStartingRoam = false
  }

  void ensureRoamBuffer()
  return true
}

export const autoLaunchRoamOnStartup = async(): Promise<boolean> => {
  await ensureProfileLoaded()
  if (!roamState.autoLaunch) return false

  await waitForUserApiReady()
  await syncColdStartIfNeeded()

  try {
    const [tempList, savedPlayInfo] = await Promise.all([
      getListMusics(LIST_IDS.TEMP).catch(() => [] as LX.Music.MusicInfo[]),
      getPlayInfo().catch(() => null),
    ])

    // 断点续播：临时列表已有上次漫游队列与记录
    if (tempList.length > 0 && savedPlayInfo?.listId === LIST_IDS.TEMP) {
      const targetIndex = savedPlayInfo.index >= 0 && savedPlayInfo.index < tempList.length
        ? savedPlayInfo.index
        : 0
      const targetMusic = tempList[targetIndex]

      switchPlayMethodForRoam()
      clearErrorSkipTimer()
      consecutiveErrors = 0
      lastErrorCountedId = null
      setRoamStatus({ active: true, loading: false })

      const alreadyRestored = playerState.playMusicInfo.listId === LIST_IDS.TEMP &&
        playerState.playMusicInfo.musicInfo?.id === targetMusic.id

      if (alreadyRestored) {
        currentSession = createSessionForCurrentTrack(targetMusic)
        play()
      } else {
        isStartingRoam = true
        try {
          await playList(LIST_IDS.TEMP, targetIndex)
          if (savedPlayInfo.time > 0) {
            setTimeout(() => {
              global.app_event.setProgress(savedPlayInfo.time, savedPlayInfo.maxTime)
            }, 600)
          }
        } finally {
          isStartingRoam = false
        }
      }

      void ensureRoamBuffer()
      return true
    }
  } catch (err) {
    console.log('[roam] resume failed, fallback to fresh start:', err)
  }

  return startRoam(true)
}

export const isAutoLaunchEnabled = (): boolean => roamState.autoLaunch

export const setAutoLaunchRoam = async(enabled: boolean) => {
  setRoamStatus({ autoLaunch: enabled })
  await saveData(AUTO_LAUNCH_STORAGE_KEY, enabled).catch(() => {})
}

export const toggleRoam = () => {
  if (roamState.loading) return
  if (roamState.active) {
    stopRoam(false)
  } else {
    void startRoam()
  }
}

export const toggleLockCurrentStyle = async() => {
  if (!roamState.active) return

  if (Boolean(roamState.lockedTag) || Boolean(roamState.lockedSeedSong)) {
    setRoamStatus({ lockedTag: null, lockedSeedSong: null })
    toast('🔓 已恢复全网混推')
    return
  }

  const curMusic = unwrapMusicInfo(playerState.playMusicInfo.musicInfo)
  if (!curMusic || curMusic.source === 'local') return

  const meta = getTrackMeta(curMusic.id)
  const inferredTags = inferMusicTags(curMusic)
  const targetTag = meta?.tag ?? inferredTags[0] ?? null
  const label = targetTag ?? `相似《${curMusic.name.slice(0, 8)}》`

  setRoamStatus({
    lockedTag: targetTag,
    lockedSeedSong: curMusic,
  })
  toast(`🔒 已锁定 · ${label}（点击解锁）`)

  // 替换队尾尚未播放的异类缓冲歌
  try {
    const tempList = getListMusicSync(LIST_IDS.TEMP)
    let idx = playerState.playInfo.playerPlayIndex
    if (tempList[idx]?.id !== curMusic.id) {
      idx = tempList.findIndex(m => m.id === curMusic.id)
    }
    const kept = idx >= 0 ? tempList.slice(0, idx + 1) : tempList
    const excludeIds = new Set(kept.map(m => m.id))
    const freshLocked = await recallBatch(INITIAL_BATCH_SIZE, {
      excludeIds,
      lockedTag: targetTag,
      lockedSeedSong: curMusic,
    })
    if (!roamState.active || (!roamState.lockedTag && !roamState.lockedSeedSong)) return
    if (!freshLocked.length) return

    for (const item of freshLocked) {
      setTrackMeta(item.musicInfo.id, item.meta)
    }
    await overwriteListMusics(LIST_IDS.TEMP, [
      ...kept,
      ...freshLocked.map(c => c.musicInfo),
    ])
    updatePlayIndex()
    schedulePreloadNextTwo(curMusic.id)
  } catch (err) {
    console.log('[roam] lock style replace queue failed:', err)
  }
}

export const handleRoamLoveTriggered = (musicInfo: LX.Music.MusicInfo) => {
  if (!roamState.active || musicInfo.source === 'local') return

  if (currentSession && currentSession.musicInfo.id === musicInfo.id) {
    if (!currentSession.loveBonusApplied) {
      currentSession.loveBonusApplied = true
      applyHighPositiveLoveBonus(musicInfo, getTrackMeta(musicInfo.id))
    }
    if (!currentSession.similarPursuitTriggered) {
      currentSession.similarPursuitTriggered = true
      void mixSimilarIntoBuffer(musicInfo, 2, true)
    }
    return
  }

  applyHighPositiveLoveBonus(musicInfo, getTrackMeta(musicInfo.id))
  void mixSimilarIntoBuffer(musicInfo, 2, true)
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
  schedulePreloadNextTwo(currentSession.musicInfo.id)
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

const handleMyListMusicUpdate = (ids: string[]) => {
  if (!roamState.active || !ids.includes(LIST_IDS.LOVE)) return
  const curMusic = unwrapMusicInfo(playerState.playMusicInfo.musicInfo)
  if (!curMusic) return
  if (currentSession && currentSession.musicInfo.id === curMusic.id && !currentSession.wasInLoveAtStart) {
    if (isMusicInLoveList(curMusic.id)) {
      handleRoamLoveTriggered(curMusic)
    }
  }
}

const handleMusicToggled = () => {
  clearErrorSkipTimer()
  cancelRoamPreload()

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
  const savedAutoLaunch = await getData<boolean>(AUTO_LAUNCH_STORAGE_KEY).catch(() => null)
  setRoamStatus({ autoLaunch: savedAutoLaunch ?? true })
  // 预热我的收藏列表到内存，确保红心判断同步准确
  void getListMusics(LIST_IDS.LOVE).catch(() => {})

  if (inited) return
  inited = true

  initAudioFade()
  setPreloaderDeadLinkCallback(() => {
    void ensureRoamBuffer()
  })

  global.app_event.on('musicToggled', handleMusicToggled)
  global.app_event.on('play', handlePlayStart)
  global.app_event.on('playerPlaying', handlePlayStart)
  global.app_event.on('pause', handlePlayPauseOrStop)
  global.app_event.on('stop', handlePlayPauseOrStop)
  global.app_event.on('playerEnded', handlePlayerEnded)
  global.app_event.on('error', handleTrackError)
  global.app_event.on('playerError', handleTrackError)
  global.app_event.on('myListMusicUpdate', handleMyListMusicUpdate)
  global.state_event.on('playProgressChanged', handlePlayProgressChanged)
}

export { useRoamStatus, useRoamMetaVersion } from './state'
export { formatTrackReasonText, getTrackMeta, inferMusicTags } from './profile'
