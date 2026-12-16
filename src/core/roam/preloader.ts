import BackgroundTimer from 'react-native-background-timer'
import { LIST_IDS } from '@/config/constant'
import { removeListMusics } from '@/core/list'
import { getMusicUrl } from '@/core/music'
import playerState from '@/store/player/state'
import { getListMusicSync } from '@/utils/listManage'
import { recordHistory } from './profile'
import { roamState } from './state'

const PRELOAD_DELAY_MS = 1500
const STAGGER_MS = 600
const PRELOAD_AHEAD_COUNT = 2

let delayTimer: number | null = null
let runToken = 0
const inFlightIds = new Set<string>()
let onDeadLinkClearedCb: (() => void) | null = null

export const setPreloaderDeadLinkCallback = (cb: () => void) => {
  onDeadLinkClearedCb = cb
}

export const cancelRoamPreload = () => {
  runToken += 1
  if (delayTimer != null) {
    BackgroundTimer.clearTimeout(delayTimer)
    delayTimer = null
  }
}

const sleepBg = async(ms: number) => new Promise<void>((resolve) => {
  BackgroundTimer.setTimeout(() => {
    resolve()
  }, ms)
})

export const preloadSingleTrack = async(
  song: LX.Music.MusicInfoOnline,
  token = runToken,
): Promise<boolean> => {
  if (!song?.id || inFlightIds.has(song.id)) return true
  inFlightIds.add(song.id)
  try {
    const url = await getMusicUrl({
      musicInfo: song,
      isRefresh: false,
      allowToggleSource: true,
    })
    if (url) return true
    throw new Error('empty music url')
  } catch {
    if (token !== runToken || !roamState.active) return false
    // 若用户已切到该曲目则不静默删曲，交由播放器错误处理
    if (playerState.playMusicInfo.musicInfo?.id === song.id) return false

    // 死链静默排雷：移出待播列表、记入历史去重（不扣分）、触发补位
    recordHistory(song)
    try {
      await removeListMusics(LIST_IDS.TEMP, [song.id])
    } catch {
      // 忽略并发移除异常
    }
    if (onDeadLinkClearedCb) onDeadLinkClearedCb()
    return false
  } finally {
    inFlightIds.delete(song.id)
  }
}

export const schedulePreloadNextTwo = (activeMusicId: string) => {
  cancelRoamPreload()
  if (!roamState.active || !activeMusicId) return
  const token = runToken

  delayTimer = BackgroundTimer.setTimeout(() => {
    delayTimer = null
    if (token !== runToken || !roamState.active) return
    if (playerState.playMusicInfo.musicInfo?.id !== activeMusicId) return

    void (async() => {
      const tempList = getListMusicSync(LIST_IDS.TEMP)
      if (!tempList.length) return
      const curIdx = tempList.findIndex(m => m.id === activeMusicId)
      if (curIdx < 0) return

      const candidates = tempList
        .slice(curIdx + 1, curIdx + 1 + PRELOAD_AHEAD_COUNT)
        .filter((m): m is LX.Music.MusicInfoOnline => m.source !== 'local')

      for (let i = 0; i < candidates.length; i++) {
        if (token !== runToken || !roamState.active) return
        if (i > 0) await sleepBg(STAGGER_MS)
        if (token !== runToken || !roamState.active) return
        await preloadSingleTrack(candidates[i], token)
      }
    })()
  }, PRELOAD_DELAY_MS)
}
