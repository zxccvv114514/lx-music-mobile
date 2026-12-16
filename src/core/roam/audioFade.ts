import BackgroundTimer from 'react-native-background-timer'
import { onTimeUpdate } from '@/core/player/timeoutExit'
import { isInitialized, setVolume } from '@/plugins/player'
import settingState from '@/store/setting/state'

const FADE_OUT_MS = 350
const FADE_IN_MS = 400
const FADE_STEPS = 10
const TIMEOUT_FADE_WINDOW_SEC = 30

let fadeTimer: number | null = null
let fadeResolve: (() => void) | null = null
let runtimeVolume = 1
let pendingFadeIn = false
let isTimeoutFading = false
let audioFadeInited = false

const getTargetVolume = (): number => {
  const v = settingState.setting['player.volume']
  if (typeof v !== 'number' || !Number.isFinite(v)) return 1
  return Math.max(0, Math.min(1, v))
}

const applyRuntimeVolume = (vol: number) => {
  const clamped = Math.max(0, Math.min(1, vol))
  runtimeVolume = clamped
  if (!isInitialized()) return
  void setVolume(clamped).catch(() => {})
}

export const cancelAudioFade = () => {
  if (fadeTimer != null) {
    BackgroundTimer.clearInterval(fadeTimer)
    fadeTimer = null
  }
  if (fadeResolve) {
    const resolve = fadeResolve
    fadeResolve = null
    resolve()
  }
}

export const restoreTargetVolume = () => {
  cancelAudioFade()
  isTimeoutFading = false
  applyRuntimeVolume(getTargetVolume())
}

export const fadeOutForTransition = async(durationMs = FADE_OUT_MS): Promise<void> => {
  cancelAudioFade()
  if (!isInitialized()) return
  const target = getTargetVolume()
  if (target <= 0.03) return

  const startVol = Math.min(runtimeVolume > 0.03 ? runtimeVolume : target, target)
  const endVol = 0.02
  const stepMs = Math.max(20, Math.round(durationMs / FADE_STEPS))
  let step = 0

  return new Promise<void>((resolve) => {
    fadeResolve = resolve
    fadeTimer = BackgroundTimer.setInterval(() => {
      step += 1
      const progress = Math.min(1, step / FADE_STEPS)
      const nextVol = startVol + (endVol - startVol) * progress
      applyRuntimeVolume(nextVol)
      if (step >= FADE_STEPS) {
        cancelAudioFade()
      }
    }, stepMs)
  })
}

export const prepareFadeIn = () => {
  cancelAudioFade()
  pendingFadeIn = true
  const target = getTargetVolume()
  if (target > 0.05) {
    applyRuntimeVolume(Math.min(0.05, target * 0.15))
  }
}

export const fadeInToTarget = (durationMs = FADE_IN_MS) => {
  if (isTimeoutFading) return
  cancelAudioFade()
  pendingFadeIn = false
  if (!isInitialized()) return

  const target = getTargetVolume()
  if (target <= 0.03) {
    applyRuntimeVolume(target)
    return
  }

  const startVol = Math.min(runtimeVolume, target * 0.25)
  const stepMs = Math.max(25, Math.round(durationMs / FADE_STEPS))
  let step = 0

  applyRuntimeVolume(startVol)
  fadeTimer = BackgroundTimer.setInterval(() => {
    step += 1
    const progress = Math.min(1, step / FADE_STEPS)
    const eased = 1 - Math.pow(1 - progress, 2)
    applyRuntimeVolume(startVol + (target - startVol) * eased)
    if (step >= FADE_STEPS) {
      applyRuntimeVolume(target)
      cancelAudioFade()
    }
  }, stepMs)
}

export const initAudioFade = () => {
  if (audioFadeInited) return
  audioFadeInited = true
  runtimeVolume = getTargetVolume()

  global.app_event.on('musicToggled', () => {
    if (isTimeoutFading) return
    prepareFadeIn()
  })

  global.app_event.on('playerPlaying', () => {
    if (isTimeoutFading) return
    if (pendingFadeIn || runtimeVolume < getTargetVolume() * 0.85) {
      fadeInToTarget(FADE_IN_MS)
    }
  })

  global.app_event.on('stop', () => {
    restoreTargetVolume()
  })

  global.state_event.on('configUpdated', (keys) => {
    if (keys.includes('player.volume')) {
      restoreTargetVolume()
    }
  })

  onTimeUpdate((time, isPlayedStop) => {
    if (time > 0 && time <= TIMEOUT_FADE_WINDOW_SEC && !isPlayedStop) {
      cancelAudioFade()
      isTimeoutFading = true
      const ratio = Math.max(0, Math.min(1, time / TIMEOUT_FADE_WINDOW_SEC))
      applyRuntimeVolume(getTargetVolume() * ratio)
    } else if (isTimeoutFading) {
      restoreTargetVolume()
    }
  })
}
