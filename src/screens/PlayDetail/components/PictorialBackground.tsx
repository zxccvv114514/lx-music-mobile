import { memo, useEffect, useRef, useState } from 'react'
import { Animated, AppState, Easing, Image, StyleSheet, View } from 'react-native'
import { defaultHeaders } from '@/components/common/Image'
import {
  resolveNextPictorialUrl,
  setActivePictorialUrl,
  usePictorialMode,
} from '@/core/roam/pictorial'
import { getCurrentTimeSlot } from '@/core/roam/profile'
import { usePlayerMusicInfo } from '@/store/player/hook'

const ROTATE_INTERVAL_MS = 20000
const CROSSFADE_MS = 900
const KEN_BURNS_HALF_MS = 9500

export default memo(() => {
  const mode = usePictorialMode()
  const musicInfo = usePlayerMusicInfo()

  const [layerAUrl, setLayerAUrl] = useState<string | null>(null)
  const [layerBUrl, setLayerBUrl] = useState<string | null>(null)
  const [isNightSlot, setIsNightSlot] = useState<boolean>(() => getCurrentTimeSlot() === 'night')

  const activeLayerRef = useRef<'A' | 'B'>('A')
  const layerAOpacity = useRef(new Animated.Value(0)).current
  const layerBOpacity = useRef(new Animated.Value(0)).current
  const kbScale = useRef(new Animated.Value(1)).current
  const kbAnimRef = useRef<Animated.CompositeAnimation | null>(null)
  const mountedRef = useRef(true)
  const appActiveRef = useRef(AppState.currentState === 'active')
  const loadingRef = useRef(false)
  const loadGenRef = useRef(0)

  const startKenBurns = () => {
    if (kbAnimRef.current) kbAnimRef.current.stop()
    kbScale.setValue(1)
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(kbScale, {
          toValue: 1.1,
          duration: KEN_BURNS_HALF_MS,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(kbScale, {
          toValue: 1,
          duration: KEN_BURNS_HALF_MS,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    )
    kbAnimRef.current = anim
    anim.start()
  }

  const stopKenBurns = () => {
    if (kbAnimRef.current) {
      kbAnimRef.current.stop()
      kbAnimRef.current = null
    }
  }

  const crossfadeToUrl = (nextUrl: string) => {
    if (!mountedRef.current) return
    setActivePictorialUrl(nextUrl)

    if (activeLayerRef.current === 'A') {
      setLayerBUrl(nextUrl)
      activeLayerRef.current = 'B'
      Animated.parallel([
        Animated.timing(layerBOpacity, {
          toValue: 1,
          duration: CROSSFADE_MS,
          useNativeDriver: true,
        }),
        Animated.timing(layerAOpacity, {
          toValue: 0,
          duration: CROSSFADE_MS,
          useNativeDriver: true,
        }),
      ]).start()
    } else {
      setLayerAUrl(nextUrl)
      activeLayerRef.current = 'A'
      Animated.parallel([
        Animated.timing(layerAOpacity, {
          toValue: 1,
          duration: CROSSFADE_MS,
          useNativeDriver: true,
        }),
        Animated.timing(layerBOpacity, {
          toValue: 0,
          duration: CROSSFADE_MS,
          useNativeDriver: true,
        }),
      ]).start()
    }
  }

  const triggerNextPictorial = async() => {
    if (!mountedRef.current || !appActiveRef.current) return
    if (mode === 'cover') {
      setActivePictorialUrl(musicInfo.pic ?? null)
      return
    }
    if (loadingRef.current) return
    loadingRef.current = true
    const gen = ++loadGenRef.current
    try {
      const nextUrl = await resolveNextPictorialUrl(mode)
      if (!mountedRef.current || gen !== loadGenRef.current) return
      if (nextUrl) {
        crossfadeToUrl(nextUrl)
      } else if (musicInfo.pic) {
        setActivePictorialUrl(musicInfo.pic)
      }
    } finally {
      loadingRef.current = false
    }
  }

  // 启动/暂停 Ken Burns 运镜并监听前后台
  useEffect(() => {
    mountedRef.current = true
    startKenBurns()
    const sub = AppState.addEventListener('change', (state) => {
      appActiveRef.current = state === 'active'
      if (appActiveRef.current) {
        setIsNightSlot(getCurrentTimeSlot() === 'night')
        startKenBurns()
      } else {
        stopKenBurns()
      }
    })
    return () => {
      mountedRef.current = false
      sub.remove()
      stopKenBurns()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 切歌或切换画报模式时切换下一张画报，并每 20 秒轮换
  useEffect(() => {
    setIsNightSlot(getCurrentTimeSlot() === 'night')
    loadGenRef.current += 1
    loadingRef.current = false

    if (mode === 'cover') {
      setLayerAUrl(null)
      setLayerBUrl(null)
      layerAOpacity.setValue(0)
      layerBOpacity.setValue(0)
      setActivePictorialUrl(musicInfo.pic ?? null)
      return
    }

    void triggerNextPictorial()
    const timer = setInterval(() => {
      setIsNightSlot(getCurrentTimeSlot() === 'night')
      void triggerNextPictorial()
    }, ROTATE_INTERVAL_MS)

    return () => {
      clearInterval(timer)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [musicInfo.id, mode])

  const fallbackCoverPic = musicInfo.pic ?? null
  const hasPictorial = mode !== 'cover' && (layerAUrl != null || layerBUrl != null)

  return (
    <View style={styles.container} pointerEvents="none">
      {/* 兜底超清专辑封面毛玻璃动态背景 */}
      {fallbackCoverPic
        ? (
          <>
            <Image
              source={{ uri: fallbackCoverPic, headers: defaultHeaders }}
              style={styles.fullImage}
              resizeMode="cover"
              blurRadius={28}
            />
            {!hasPictorial && (
              <Animated.Image
                source={{ uri: fallbackCoverPic, headers: defaultHeaders }}
                style={[styles.fullImage, { opacity: 0.55, transform: [{ scale: kbScale }] }]}
                resizeMode="cover"
              />
            )}
          </>
          )
        : <View style={styles.darkFallback} />}

      {/* 双缓冲高清氛围画报层 A */}
      {layerAUrl != null && (
        <Animated.Image
          source={{ uri: layerAUrl }}
          style={[
            styles.fullImage,
            {
              opacity: layerAOpacity,
              transform: [{ scale: kbScale }],
            },
          ]}
          resizeMode="cover"
        />
      )}

      {/* 双缓冲高清氛围画报层 B */}
      {layerBUrl != null && (
        <Animated.Image
          source={{ uri: layerBUrl }}
          style={[
            styles.fullImage,
            {
              opacity: layerBOpacity,
              transform: [{ scale: kbScale }],
            },
          ]}
          resizeMode="cover"
        />
      )}

      {/* 主体暗角护眼遮罩（深夜更柔和防刺眼） */}
      <View
        style={[
          StyleSheet.absoluteFillObject,
          { backgroundColor: isNightSlot ? 'rgba(6, 8, 14, 0.62)' : 'rgba(8, 10, 16, 0.44)' },
        ]}
      />
      {/* 顶部与底部柔和暗带，保证白字歌词与神评清晰易读 */}
      <View style={styles.topScrim} />
      <View style={styles.bottomScrim} />
    </View>
  )
})

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#0c1018',
    overflow: 'hidden',
  },
  darkFallback: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#111622',
  },
  fullImage: {
    ...StyleSheet.absoluteFillObject,
    width: '100%',
    height: '100%',
  },
  topScrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 150,
    backgroundColor: 'rgba(0, 0, 0, 0.24)',
  },
  bottomScrim: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 230,
    backgroundColor: 'rgba(0, 0, 0, 0.32)',
  },
})
