import { memo, useEffect } from 'react'
import { Animated, View, AppState } from 'react-native'
import { screenkeepAwake, screenUnkeepAwake } from '@/utils/nativeModules/utils'
import StatusBar from '@/components/common/StatusBar'
import MoreBtn from './MoreBtn'

import Header from './components/Header'
import { setComponentId } from '@/core/common'
import { COMPONENT_IDS } from '@/config/constant'
import PageContent from '@/components/PageContent'
import commonState, { type InitState as CommonState } from '@/store/common/state'

import Pic from './Pic'
import Lyric from './Lyric'
import Player from './Player'
import PictorialBackground from '../components/PictorialBackground'
import WeatherParticleLayer from '../components/WeatherParticleLayer'
import GodCommentCard from '../components/GodCommentCard'
import { BlankFrameView, HeartBloomView } from '../components/ImmersiveFrameOverlay'
import { useImmersiveGestures } from '../components/useImmersiveGestures'
import { createStyle } from '@/utils/tools'
import { marginLeftRaw } from './constant'
import { useStatusbarHeight } from '@/store/common/hook'

export default memo(({ componentId }: { componentId: string }) => {
  const statusBarHeight = useStatusbarHeight()
  const {
    frameMode,
    controlsOpacity,
    heartScale,
    heartOpacity,
    panHandlers,
    onStageTouchStart,
    onStageTouchEnd,
  } = useImmersiveGestures()

  useEffect(() => {
    setComponentId(COMPONENT_IDS.playDetail, componentId)
    screenkeepAwake()
    let appstateListener = AppState.addEventListener('change', (state) => {
      switch (state) {
        case 'active':
          if (!commonState.componentIds.comment) screenkeepAwake()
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
    <PageContent>
      <StatusBar />
      <View style={styles.root} {...panHandlers}>
        <PictorialBackground />
        <WeatherParticleLayer />

        <Animated.View
          style={{ ...styles.container, paddingTop: statusBarHeight, opacity: controlsOpacity }}
          pointerEvents={frameMode ? 'none' : 'auto'}
        >
          <View style={styles.left}>
            <Header />
            <View style={styles.leftContent}>
              <MoreBtn />
              <Pic componentId={componentId} />
            </View>
            <Player />
          </View>
          <View
            style={styles.right}
            onTouchStart={onStageTouchStart}
            onTouchEnd={onStageTouchEnd}
          >
            <Lyric />
            <View
              onTouchStart={(e) => { e.stopPropagation() }}
              onTouchEnd={(e) => { e.stopPropagation() }}
            >
              <GodCommentCard />
            </View>
          </View>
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

        <HeartBloomView scale={heartScale} opacity={heartOpacity} />
      </View>
    </PageContent>
  )
})

const styles = createStyle({
  root: {
    flex: 1,
    position: 'relative',
  },
  container: {
    flex: 1,
    flexDirection: 'row',
  },
  left: {
    flex: 1,
    width: '45%',
    paddingBottom: 10,
  },
  leftContent: {
    flexShrink: 1,
    flexGrow: 0,
    marginLeft: marginLeftRaw,
  },
  right: {
    width: '55%',
    flexGrow: 0,
    flexShrink: 0,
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
