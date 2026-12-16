import { memo } from 'react'
import { StyleSheet, TouchableOpacity } from 'react-native'
import Text from '@/components/common/Text'
import {
  formatTrackReasonText,
  getTrackMeta,
  showRoamProfileToast,
  toggleLockCurrentStyle,
  useRoamMetaVersion,
  useRoamStatus,
} from '@/core/roam'
import { usePlayerMusicInfo } from '@/store/player/hook'
import { useTheme } from '@/store/theme/hook'

export default memo(() => {
  const theme = useTheme()
  const musicInfo = usePlayerMusicInfo()
  const { active, lockedTag, lockedSeedSong } = useRoamStatus()
  // 订阅元信息版本号，确保后台写入的溯源胶囊立即刷新
  useRoamMetaVersion()

  if (!active || !musicInfo.id) return null

  const isLocked = Boolean(lockedTag) || Boolean(lockedSeedSong)
  const meta = getTrackMeta(musicInfo.id)
  const label = isLocked
    ? `🔒 已锁定 · ${lockedTag ?? (lockedSeedSong ? `《${lockedSeedSong.name.slice(0, 8)}》` : '当前风格')}（点击解锁）`
    : formatTrackReasonText(meta)

  return (
    <TouchableOpacity
      activeOpacity={0.75}
      onPress={() => { void toggleLockCurrentStyle() }}
      onLongPress={showRoamProfileToast}
      delayLongPress={400}
      style={[
        styles.pill,
        {
          backgroundColor: isLocked ? theme['c-primary'] : 'rgba(255, 255, 255, 0.18)',
          borderColor: isLocked ? theme['c-primary'] : 'rgba(255, 255, 255, 0.28)',
        },
      ]}
    >
      <Text size={10.5} color="#ffffff" numberOfLines={1} style={styles.text}>
        {label}
      </Text>
    </TouchableOpacity>
  )
})

const styles = StyleSheet.create({
  pill: {
    alignSelf: 'flex-start',
    marginTop: 2,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: '100%',
  },
  text: {
    textShadowColor: 'rgba(0, 0, 0, 0.45)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
})
