import { memo, useEffect, useState } from 'react'
import { Animated, StyleSheet, TouchableOpacity, View } from 'react-native'
import { Icon } from '@/components/common/Icon'
import Text from '@/components/common/Text'
import { saveCurrentPictorialToGallery } from '@/core/roam/pictorial'
import { useRoamWeather } from '@/core/roam/weather'
import { useLrcPlay, useLrcSet } from '@/plugins/lyric'
import { useStatusbarHeight } from '@/store/common/hook'
import { usePlayerMusicInfo } from '@/store/player/hook'
import GodCommentCard from './GodCommentCard'

const formatClockHHMM = (date = new Date()): string => {
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

export const HeartBloomView = memo(({
  scale,
  opacity,
}: {
  scale: Animated.Value
  opacity: Animated.Value
}) => {
  return (
    <View style={styles.heartWrap} pointerEvents="none">
      <Animated.View style={{ opacity, transform: [{ scale }] }}>
        <Icon name="love" rawSize={80} color="#ff4d6d" />
      </Animated.View>
    </View>
  )
})

export const BlankFrameView = memo(({
  visible,
}: {
  visible: boolean
}) => {
  const statusBarHeight = useStatusbarHeight()
  const weather = useRoamWeather()
  const musicInfo = usePlayerMusicInfo()
  const lyricLines = useLrcSet()
  const { line } = useLrcPlay()
  const [clockText, setClockText] = useState<string>(() => formatClockHHMM())

  useEffect(() => {
    if (!visible) return
    setClockText(formatClockHHMM())
    const timer = setInterval(() => {
      setClockText(formatClockHHMM())
    }, 15000)
    return () => {
      clearInterval(timer)
    }
  }, [visible])

  if (!visible) return null

  const activeIdx = Math.max(0, Math.min(line, lyricLines.length - 1))
  const prevLine = activeIdx > 0 ? lyricLines[activeIdx - 1] : null
  const curLine = lyricLines[activeIdx] ?? null
  const nextLine = activeIdx + 1 < lyricLines.length ? lyricLines[activeIdx + 1] : null

  return (
    <View style={styles.frameContainer} pointerEvents="box-none">
      {/* 左上角极简数字时钟与天气陪伴标语 */}
      <View style={[styles.clockBlock, { top: statusBarHeight + 18 }]} pointerEvents="none">
        <Text size={40} color="rgba(255,255,255,0.92)" style={styles.clockText}>
          {clockText}
        </Text>
        <Text size={12} color="rgba(255,255,255,0.72)" style={styles.weatherText}>
          {weather.label}
        </Text>
        {!!musicInfo.name && (
          <Text size={11.5} color="rgba(255,255,255,0.58)" numberOfLines={1} style={styles.songCaption}>
            {musicInfo.name}{musicInfo.singer ? ` - ${musicInfo.singer}` : ''}
          </Text>
        )}
      </View>

      {/* 中下部 2~3 行焦点歌词 + 神评微光浮卡 */}
      <View style={styles.bottomArea} pointerEvents="box-none">
        <View style={styles.focusLyricBox} pointerEvents="none">
          {prevLine && (
            <Text size={14} color="rgba(255,255,255,0.42)" numberOfLines={1} style={styles.subLyric}>
              {prevLine.text}
            </Text>
          )}
          {curLine && (
            <>
              <Text size={20} color="#ffffff" numberOfLines={2} style={styles.activeLyric}>
                {curLine.text}
              </Text>
              {curLine.extendedLyrics.map((ext, idx) => (
                <Text key={idx} size={14} color="rgba(255,255,255,0.78)" numberOfLines={2} style={styles.transLyric}>
                  {ext}
                </Text>
              ))}
            </>
          )}
          {nextLine && (
            <Text size={14} color="rgba(255,255,255,0.45)" numberOfLines={1} style={styles.subLyric}>
              {nextLine.text}
            </Text>
          )}
        </View>

        <View
          onTouchStart={(e) => { e.stopPropagation() }}
          onTouchEnd={(e) => { e.stopPropagation() }}
        >
          <GodCommentCard />
        </View>

        {/* 角落低透明度一键存壁纸图标按钮 */}
        <View style={styles.cornerRow} pointerEvents="box-none">
          <View
            onTouchStart={(e) => { e.stopPropagation() }}
            onTouchEnd={(e) => { e.stopPropagation() }}
          >
            <TouchableOpacity
              activeOpacity={0.75}
              style={styles.saveBtn}
              onPress={() => { void saveCurrentPictorialToGallery() }}
            >
              <Icon name="download-2" size={16} color="rgba(255,255,255,0.72)" />
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </View>
  )
})

const styles = StyleSheet.create({
  heartWrap: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 40,
  },
  frameContainer: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'space-between',
    zIndex: 20,
  },
  clockBlock: {
    position: 'absolute',
    left: 22,
    right: 22,
  },
  clockText: {
    fontWeight: '300',
    letterSpacing: 1.5,
    textShadowColor: 'rgba(0, 0, 0, 0.55)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 6,
  },
  weatherText: {
    marginTop: 2,
    textShadowColor: 'rgba(0, 0, 0, 0.5)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  songCaption: {
    marginTop: 6,
    textShadowColor: 'rgba(0, 0, 0, 0.5)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  bottomArea: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 24,
  },
  focusLyricBox: {
    paddingHorizontal: 24,
    marginBottom: 14,
  },
  activeLyric: {
    fontWeight: '700',
    textAlign: 'center',
    lineHeight: 28,
    marginVertical: 5,
    textShadowColor: 'rgba(0, 0, 0, 0.68)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 5,
  },
  transLyric: {
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 4,
    textShadowColor: 'rgba(0, 0, 0, 0.6)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  subLyric: {
    textAlign: 'center',
    lineHeight: 20,
    textShadowColor: 'rgba(0, 0, 0, 0.5)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  cornerRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingHorizontal: 20,
    marginTop: 4,
  },
  saveBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(0, 0, 0, 0.28)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.22)',
    justifyContent: 'center',
    alignItems: 'center',
  },
})
