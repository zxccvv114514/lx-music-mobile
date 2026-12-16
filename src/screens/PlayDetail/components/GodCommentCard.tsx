import { memo, useEffect, useRef, useState } from 'react'
import {
  Animated,
  AppState,
  FlatList,
  Modal,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native'
import { Icon } from '@/components/common/Icon'
import Text from '@/components/common/Text'
import { fetchCuratedComments, formatLikedCount } from '@/core/roam/comments'
import type { RoamCommentItem } from '@/core/roam/types'
import { usePlayerMusicInfo } from '@/store/player/hook'
import playerState from '@/store/player/state'

const ROTATE_MS = 15000

const unwrapMusicInfo = (info: LX.Player.PlayMusic | null): LX.Music.MusicInfo | null => {
  if (!info) return null
  return 'progress' in info ? info.metadata.musicInfo : info
}

export default memo(() => {
  const playerMusicInfo = usePlayerMusicInfo()
  const [cardComments, setCardComments] = useState<RoamCommentItem[]>([])
  const [allComments, setAllComments] = useState<RoamCommentItem[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [modalVisible, setModalVisible] = useState(false)

  const fadeAnim = useRef(new Animated.Value(1)).current
  const appActiveRef = useRef(AppState.currentState === 'active')

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      appActiveRef.current = state === 'active'
    })
    return () => {
      sub.remove()
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const rawInfo = unwrapMusicInfo(playerState.playMusicInfo.musicInfo)
    setCardComments([])
    setAllComments([])
    setActiveIndex(0)
    fadeAnim.setValue(1)

    if (!rawInfo) return
    void fetchCuratedComments(rawInfo).then(res => {
      if (cancelled) return
      setCardComments(res.cardComments)
      setAllComments(res.allComments)
      setActiveIndex(0)
    })

    return () => {
      cancelled = true
    }
  }, [playerMusicInfo.id, fadeAnim])

  useEffect(() => {
    if (cardComments.length <= 1) return
    const timer = setInterval(() => {
      if (!appActiveRef.current || modalVisible) return
      Animated.timing(fadeAnim, {
        toValue: 0,
        duration: 280,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (!finished) return
        setActiveIndex(prev => (prev + 1) % cardComments.length)
        Animated.timing(fadeAnim, {
          toValue: 1,
          duration: 360,
          useNativeDriver: true,
        }).start()
      })
    }, ROTATE_MS)

    return () => {
      clearInterval(timer)
    }
  }, [cardComments.length, fadeAnim, modalVisible])

  if (!cardComments.length) return null

  const current = cardComments[activeIndex % cardComments.length]

  return (
    <>
      <TouchableOpacity
        activeOpacity={0.82}
        style={styles.card}
        onPress={() => { setModalVisible(true) }}
      >
        <Animated.View style={{ opacity: fadeAnim }}>
          <Text size={12.5} color="rgba(255,255,255,0.94)" numberOfLines={2} style={styles.quoteText}>
            “{current.text}”
          </Text>
          <View style={styles.metaRow}>
            <Text size={10.5} color="rgba(255,255,255,0.68)" numberOfLines={1}>
              @{current.userName} · 🔥 {formatLikedCount(current.likedCount)}
            </Text>
          </View>
        </Animated.View>
      </TouchableOpacity>

      <Modal
        visible={modalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => { setModalVisible(false) }}
      >
        <View style={styles.modalRoot}>
          <TouchableOpacity
            style={styles.modalBackdrop}
            activeOpacity={1}
            onPress={() => { setModalVisible(false) }}
          />
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text size={15} color="#ffffff" style={styles.modalTitle}>
                精选神评（{allComments.length}）
              </Text>
              <TouchableOpacity
                style={styles.closeBtn}
                onPress={() => { setModalVisible(false) }}
              >
                <Icon name="close" size={16} color="rgba(255,255,255,0.8)" />
              </TouchableOpacity>
            </View>
            <FlatList
              data={allComments}
              keyExtractor={item => item.id}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.listContent}
              renderItem={({ item }) => (
                <View style={styles.commentItem}>
                  <View style={styles.commentItemHeader}>
                    <Text size={12} color="rgba(255,255,255,0.75)" numberOfLines={1} style={styles.userName}>
                      @{item.userName}
                    </Text>
                    <Text size={11} color="rgba(255,204,128,0.9)">
                      🔥 {formatLikedCount(item.likedCount)}
                    </Text>
                  </View>
                  <Text size={13.5} color="rgba(255,255,255,0.95)" style={styles.commentBody}>
                    {item.text}
                  </Text>
                  {!!(item.timeStr ?? item.location) && (
                    <Text size={10.5} color="rgba(255,255,255,0.45)" style={styles.commentFoot}>
                      {[item.timeStr, item.location].filter(Boolean).join(' · ')}
                    </Text>
                  )}
                </View>
              )}
            />
          </View>
        </View>
      </Modal>
    </>
  )
})

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 18,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: 'rgba(14, 18, 28, 0.48)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.16)',
  },
  quoteText: {
    lineHeight: 18,
    textShadowColor: 'rgba(0, 0, 0, 0.5)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginTop: 4,
  },
  modalRoot: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modalBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  modalSheet: {
    height: '58%',
    backgroundColor: 'rgba(18, 22, 32, 0.96)',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    paddingTop: 12,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255, 255, 255, 0.12)',
  },
  modalTitle: {
    fontWeight: '600',
  },
  closeBtn: {
    padding: 6,
  },
  listContent: {
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  commentItem: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255, 255, 255, 0.08)',
  },
  commentItemHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  userName: {
    flex: 1,
    marginRight: 8,
  },
  commentBody: {
    lineHeight: 20,
  },
  commentFoot: {
    marginTop: 4,
  },
})
