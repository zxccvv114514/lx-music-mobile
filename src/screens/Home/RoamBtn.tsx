import { memo } from 'react'
import { ActivityIndicator, TouchableOpacity } from 'react-native'
import { Icon } from '@/components/common/Icon'
import Text from '@/components/common/Text'
import { showRoamProfileToast, toggleRoam, useRoamStatus } from '@/core/roam'
import { useTheme } from '@/store/theme/hook'
import { createStyle } from '@/utils/tools'

export default memo(() => {
  const theme = useTheme()
  const { active, loading } = useRoamStatus()

  const bgColor = active ? theme['c-primary'] : theme['c-button-background']
  const fgColor = active ? '#ffffff' : theme['c-font-label']

  return (
    <TouchableOpacity
      style={{
        ...styles.btn,
        backgroundColor: bgColor,
        opacity: loading ? 0.65 : 1,
      }}
      activeOpacity={0.7}
      disabled={loading}
      onPress={toggleRoam}
      onLongPress={showRoamProfileToast}
      delayLongPress={400}
    >
      {loading
        ? <ActivityIndicator size={12} color={fgColor} style={styles.icon} />
        : <Icon name="list-random" color={fgColor} size={12} style={styles.icon} />}
      <Text size={12} color={fgColor} numberOfLines={1}>
        {loading ? '漫游中' : '漫游FM'}
      </Text>
    </TouchableOpacity>
  )
})

const styles = createStyle({
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 14,
    marginHorizontal: 4,
    flexShrink: 0,
  },
  icon: {
    marginRight: 4,
  },
})
