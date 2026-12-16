import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Animated, AppState, Dimensions, Easing, StyleSheet, View } from 'react-native'
import { useRoamWeather } from '@/core/roam/weather'
import type { WeatherKind } from '@/core/roam/types'

const PARTICLE_COUNT = 14

interface ParticleSeed {
  id: number
  startXRatio: number
  size: number
  duration: number
  delay: number
  driftX: number
  baseOpacity: number
}

const createSeeds = (kind: WeatherKind): ParticleSeed[] => {
  const count = kind === 'night' || kind === 'clear' ? 12 : PARTICLE_COUNT
  const list: ParticleSeed[] = []
  for (let i = 0; i < count; i++) {
    const frac = (i + 0.3 + Math.random() * 0.5) / count
    if (kind === 'rain') {
      list.push({
        id: i,
        startXRatio: frac,
        size: 1.5,
        duration: 1400 + Math.floor(Math.random() * 900),
        delay: Math.floor(Math.random() * 1600),
        driftX: -28 - Math.random() * 18,
        baseOpacity: 0.24 + Math.random() * 0.22,
      })
    } else if (kind === 'snow') {
      list.push({
        id: i,
        startXRatio: frac,
        size: 3 + Math.random() * 3.5,
        duration: 5500 + Math.floor(Math.random() * 3200),
        delay: Math.floor(Math.random() * 4000),
        driftX: (Math.random() - 0.5) * 45,
        baseOpacity: 0.35 + Math.random() * 0.35,
      })
    } else if (kind === 'night') {
      list.push({
        id: i,
        startXRatio: frac,
        size: 3 + Math.random() * 3,
        duration: 6000 + Math.floor(Math.random() * 4500),
        delay: Math.floor(Math.random() * 3500),
        driftX: (Math.random() - 0.5) * 40,
        baseOpacity: 0.32 + Math.random() * 0.38,
      })
    } else {
      list.push({
        id: i,
        startXRatio: frac,
        size: 2.5 + Math.random() * 2.5,
        duration: 7500 + Math.floor(Math.random() * 4500),
        delay: Math.floor(Math.random() * 3500),
        driftX: (Math.random() - 0.5) * 32,
        baseOpacity: 0.16 + Math.random() * 0.18,
      })
    }
  }
  return list
}

const ParticleItem = memo(({
  seed,
  kind,
  winW,
  winH,
  running,
}: {
  seed: ParticleSeed
  kind: WeatherKind
  winW: number
  winH: number
  running: boolean
}) => {
  const progress = useRef(new Animated.Value(0)).current
  const animRef = useRef<Animated.CompositeAnimation | null>(null)

  useEffect(() => {
    if (!running) {
      if (animRef.current) {
        animRef.current.stop()
        animRef.current = null
      }
      return
    }

    progress.setValue(0)
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay(seed.delay),
        Animated.timing(progress, {
          toValue: 1,
          duration: seed.duration,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
      ]),
    )
    animRef.current = loop
    loop.start()

    return () => {
      loop.stop()
      animRef.current = null
    }
  }, [running, seed.delay, seed.duration, progress])

  const startX = seed.startXRatio * winW
  const isRising = kind === 'night' || kind === 'clear'

  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: isRising ? [winH * 0.92, winH * 0.08] : [-30, winH + 30],
  })

  const translateX = progress.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: isRising
      ? [startX, startX + seed.driftX, startX - seed.driftX * 0.5]
      : [startX, startX + seed.driftX * 0.5, startX + seed.driftX],
  })

  const opacity = progress.interpolate({
    inputRange: [0, 0.15, 0.85, 1],
    outputRange: [0, seed.baseOpacity, seed.baseOpacity, 0],
  })

  if (kind === 'rain') {
    return (
      <Animated.View
        style={[
          styles.rainDrop,
          {
            width: seed.size,
            height: 18 + (seed.id % 3) * 6,
            opacity,
            transform: [{ translateX }, { translateY }, { rotate: '12deg' }],
          },
        ]}
      />
    )
  }

  const bgColor = kind === 'snow'
    ? 'rgba(255, 255, 255, 0.92)'
    : kind === 'night'
      ? 'rgba(255, 224, 150, 0.9)'
      : 'rgba(255, 244, 214, 0.75)'

  return (
    <Animated.View
      style={{
        position: 'absolute',
        width: seed.size,
        height: seed.size,
        borderRadius: seed.size / 2,
        backgroundColor: bgColor,
        opacity,
        transform: [{ translateX }, { translateY }],
      }}
    />
  )
})

export default memo(() => {
  const weather = useRoamWeather()
  const { width: winW, height: winH } = Dimensions.get('window')
  const [appActive, setAppActive] = useState(AppState.currentState === 'active')
  const seeds = useMemo(() => createSeeds(weather.kind), [weather.kind])

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      setAppActive(state === 'active')
    })
    return () => {
      sub.remove()
    }
  }, [])

  return (
    <View style={StyleSheet.absoluteFillObject} pointerEvents="none">
      {seeds.map(seed => (
        <ParticleItem
          key={`${weather.kind}_${seed.id}`}
          seed={seed}
          kind={weather.kind}
          winW={winW}
          winH={winH}
          running={appActive}
        />
      ))}
    </View>
  )
})

const styles = StyleSheet.create({
  rainDrop: {
    position: 'absolute',
    borderRadius: 1,
    backgroundColor: 'rgba(210, 232, 255, 0.72)',
  },
})
