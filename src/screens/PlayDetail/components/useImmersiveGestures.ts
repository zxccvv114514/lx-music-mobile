import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Animated, type GestureResponderEvent, PanResponder } from 'react-native'
import { LIST_IDS } from '@/config/constant'
import { addListMusics } from '@/core/list'
import { playNext, playPrev } from '@/core/player/player'
import { handleRoamLoveTriggered } from '@/core/roam'
import playerState from '@/store/player/state'
import settingState from '@/store/setting/state'
import { getListMusicSync } from '@/utils/listManage'
import { toast } from '@/utils/tools'

const TAP_MAX_DIST = 10
const TAP_MAX_MS = 240
const DOUBLE_TAP_WINDOW_MS = 280
const SWIPE_THRESHOLD_DX = 65

const unwrapMusicInfo = (info: LX.Player.PlayMusic | null): LX.Music.MusicInfo | null => {
  if (!info) return null
  return 'progress' in info ? info.metadata.musicInfo : info
}

export const useImmersiveGestures = () => {
  const [frameMode, setFrameMode] = useState(false)
  const controlsOpacity = useRef(new Animated.Value(1)).current
  const heartScale = useRef(new Animated.Value(0.4)).current
  const heartOpacity = useRef(new Animated.Value(0)).current

  const touchStartRef = useRef<{ x: number, y: number, time: number } | null>(null)
  const lastTapTimeRef = useRef(0)
  const singleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const toggleFrameMode = useCallback(() => {
    setFrameMode(prev => {
      const next = !prev
      Animated.timing(controlsOpacity, {
        toValue: next ? 0 : 1,
        duration: 240,
        useNativeDriver: true,
      }).start()
      return next
    })
  }, [controlsOpacity])

  const triggerDoubleTapHeart = useCallback(() => {
    heartScale.setValue(0.4)
    heartOpacity.setValue(0)
    Animated.sequence([
      Animated.parallel([
        Animated.spring(heartScale, {
          toValue: 1.25,
          friction: 5,
          useNativeDriver: true,
        }),
        Animated.timing(heartOpacity, {
          toValue: 1,
          duration: 140,
          useNativeDriver: true,
        }),
      ]),
      Animated.parallel([
        Animated.timing(heartScale, {
          toValue: 1.48,
          duration: 380,
          useNativeDriver: true,
        }),
        Animated.timing(heartOpacity, {
          toValue: 0,
          duration: 380,
          useNativeDriver: true,
        }),
      ]),
    ]).start()

    const curMusic = unwrapMusicInfo(playerState.playMusicInfo.musicInfo)
    if (!curMusic) return

    const alreadyLoved = getListMusicSync(LIST_IDS.LOVE).some(m => m.id === curMusic.id)
    if (alreadyLoved) {
      toast('❤️ 已在我的收藏中')
    } else {
      void addListMusics(
        LIST_IDS.LOVE,
        [curMusic],
        settingState.setting['list.addMusicLocationType'],
      )
      toast('❤️ 已加入收藏并追推相似好歌')
    }
    handleRoamLoveTriggered(curMusic)
  }, [heartOpacity, heartScale])

  const panResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_evt, gs) => {
      return Math.abs(gs.dx) > 30 && Math.abs(gs.dx) > Math.abs(gs.dy) * 1.8
    },
    onPanResponderTerminationRequest: () => false,
    onPanResponderRelease: (_evt, gs) => {
      touchStartRef.current = null
      if (gs.dx < -SWIPE_THRESHOLD_DX) {
        void playNext()
      } else if (gs.dx > SWIPE_THRESHOLD_DX) {
        void playPrev()
      }
    },
  }), [])

  const onStageTouchStart = useCallback((evt: GestureResponderEvent) => {
    const { pageX, pageY } = evt.nativeEvent
    touchStartRef.current = { x: pageX, y: pageY, time: Date.now() }
  }, [])

  const onStageTouchEnd = useCallback((evt: GestureResponderEvent) => {
    const start = touchStartRef.current
    touchStartRef.current = null
    if (!start) return

    const { pageX, pageY } = evt.nativeEvent
    const dist = Math.hypot(pageX - start.x, pageY - start.y)
    const elapsed = Date.now() - start.time

    if (dist >= TAP_MAX_DIST || elapsed >= TAP_MAX_MS) return

    const now = Date.now()
    if (now - lastTapTimeRef.current < DOUBLE_TAP_WINDOW_MS) {
      lastTapTimeRef.current = 0
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current)
        singleTapTimerRef.current = null
      }
      triggerDoubleTapHeart()
      return
    }

    lastTapTimeRef.current = now
    if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current)
    singleTapTimerRef.current = setTimeout(() => {
      singleTapTimerRef.current = null
      lastTapTimeRef.current = 0
      toggleFrameMode()
    }, DOUBLE_TAP_WINDOW_MS)
  }, [toggleFrameMode, triggerDoubleTapHeart])

  useEffect(() => {
    return () => {
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current)
        singleTapTimerRef.current = null
      }
    }
  }, [])

  return {
    frameMode,
    controlsOpacity,
    heartScale,
    heartOpacity,
    panHandlers: panResponder.panHandlers,
    onStageTouchStart,
    onStageTouchEnd,
  }
}
