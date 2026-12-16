import { memo, useState, useRef, useMemo, useEffect } from 'react'
import { Animated, View, AppState } from 'react-native'

import Header from './components/Header'
import Player from './Player'
import PagerView, { type PagerViewOnPageSelectedEvent } from 'react-native-pager-view'
import Pic from './Pic'
import Lyric from './Lyric'
import PictorialBackground from '../components/PictorialBackground'
import WeatherParticleLayer from '../components/WeatherParticleLayer'
import GodCommentCard from '../components/GodCommentCard'
import { BlankFrameView, HeartBloomView } from '../components/ImmersiveFrameOverlay'
import { useImmersiveGestures } from '../components/useImmersiveGestures'
import { screenkeepAwake, screenUnkeepAwake } from '@/utils/nativeModules/utils'
import commonState, { type InitState as CommonState } from '@/store/common/state'
import { createStyle } from '@/utils/tools'

const LyricPage = ({ activeIndex }: { activeIndex: number }) => {
  const initedRef = useRef(true)
  const lyric = useMemo(() => <Lyric />, [])
  switch (activeIndex) {
    case 1:
      if (!initedRef.current) initedRef.current = true
      return lyric
    default:
      return initedRef.current ? lyric : null
  }
}

export default memo(({ componentId }: { componentId: string }) => {
  // 默认直接进入全屏歌词页（index = 1）
  const [pageIndex, setPageIndex] = useState(1)
  const showLyricRef = useRef(true)

  const {
    frameMode,
    controlsOpacity,
    heartScale,
    heartOpacity,
    panHandlers,
    onStageTouchStart,
    onStageTouchEnd,
  } = useImmersiveGestures()

  const onPageSelected = ({ nativeEvent }: PagerViewOnPageSelectedEvent) => {
    setPageIndex(nativeEvent.position)
    showLyricRef.current = nativeEvent.position == 1
    if (showLyricRef.current) {
      screenkeepAwake()
    } else {
      screenUnkeepAwake()
    }
  }

  useEffect(() => {
    screenkeepAwake()
    let appstateListener = AppState.addEventListener('change', (state) => {
      switch (state) {
        case 'active':
          if (showLyricRef.current && !commonState.componentIds.comment) screenkeepAwake()
          break
        case 'background':
          screenUnkeepAwake()
          break
      }
    })

    const handleComponentIdsChange = (ids: CommonState['componentIds']) => {
      if (ids.comment) screenUnkeepAwake()
      else if (AppState.currentState == 'active') screenkeepAwake()
    }

    global.state_event.on('componentIdsUpdated', handleComponentIdsChange)

    return () => {
      global.state_event.off('componentIdsUpdated', handleComponentIdsChange)
      appstateListener.remove()
      screenUnkeepAwake()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <View style={styles.root}>
      <PictorialBackground />
      <WeatherParticleLayer />

      <View
        style={styles.foreground}
        {...panHandlers}
      >
        <Animated.View
          style={{ opacity: controlsOpacity }}
          pointerEvents={frameMode ? 'none' : 'auto'}
        >
          <Header />
        </Animated.View>

        <View
          style={styles.container}
          onTouchStart={onStageTouchStart}
          onTouchEnd={onStageTouchEnd}
        >
          <Animated.View
            style={[styles.stageWrap, { opacity: controlsOpacity }]}
            pointerEvents={frameMode ? 'none' : 'auto'}
          >
            <PagerView
              initialPage={1}
              scrollEnabled={pageIndex === 0}
              onPageSelected={onPageSelected}
              style={styles.pagerView}
            >
              <View collapsable={false}>
                <Pic componentId={componentId} />
              </View>
              <View collapsable={false}>
                <LyricPage activeIndex={pageIndex} />
              </View>
            </PagerView>
            <View
              onTouchStart={(e) => { e.stopPropagation() }}
              onTouchEnd={(e) => { e.stopPropagation() }}
            >
              <GodCommentCard />
            </View>
          </Animated.View>
        </View>

        <Animated.View
          style={{ opacity: controlsOpacity }}
          pointerEvents={frameMode ? 'none' : 'auto'}
        >
          <Player />
        </Animated.View>

        {frameMode && (
          <View
            style={styles.frameTapLayer}
            onTouchStart={onStageTouchStart}
            onTouchEnd={onStageTouchEnd}
          >
            <BlankFrameView visible={frameMode} />
          </View>
        )}
      </View>

      <HeartBloomView scale={heartScale} opacity={heartOpacity} />
    </View>
  )
})

const styles = createStyle({
  root: {
    flex: 1,
    position: 'relative',
  },
  foreground: {
    flex: 1,
    flexDirection: 'column',
  },
  container: {
    flex: 1,
    flexDirection: 'column',
    position: 'relative',
  },
  stageWrap: {
    flex: 1,
    flexDirection: 'column',
  },
  pagerView: {
    flex: 1,
  },
  frameTapLayer: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    zIndex: 25,
  },
})
