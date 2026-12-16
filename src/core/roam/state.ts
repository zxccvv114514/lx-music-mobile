import { useEffect, useState } from 'react'
import type { RoamStatus } from './types'

type PlayMethod = LX.AppSetting['player.togglePlayMethod']

export interface RoamRuntimeState extends RoamStatus {
  savedPlayMethod: PlayMethod | null
  metaVersion: number
}

export const roamState: RoamRuntimeState = {
  active: false,
  loading: false,
  savedPlayMethod: null,
  lockedTag: null,
  lockedSeedSong: null,
  autoLaunch: true,
  metaVersion: 0,
}

const listeners = new Set<() => void>()

const emitChange = () => {
  for (const listener of listeners) {
    listener()
  }
}

export const notifyRoamMetaChanged = () => {
  roamState.metaVersion += 1
  emitChange()
}

export const setRoamStatus = (partial: Partial<RoamStatus>) => {
  let changed = false
  if (partial.active !== undefined && partial.active !== roamState.active) {
    roamState.active = partial.active
    changed = true
  }
  if (partial.loading !== undefined && partial.loading !== roamState.loading) {
    roamState.loading = partial.loading
    changed = true
  }
  if (partial.lockedTag !== undefined && partial.lockedTag !== roamState.lockedTag) {
    roamState.lockedTag = partial.lockedTag
    changed = true
  }
  if (partial.lockedSeedSong !== undefined && partial.lockedSeedSong !== roamState.lockedSeedSong) {
    roamState.lockedSeedSong = partial.lockedSeedSong
    changed = true
  }
  if (partial.autoLaunch !== undefined && partial.autoLaunch !== roamState.autoLaunch) {
    roamState.autoLaunch = partial.autoLaunch
    changed = true
  }
  if (changed) emitChange()
}

export const setSavedPlayMethod = (method: PlayMethod | null) => {
  roamState.savedPlayMethod = method
}

export const subscribeRoamStatus = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useRoamStatus = (): RoamStatus => {
  const [status, setStatus] = useState<RoamStatus>(() => ({
    active: roamState.active,
    loading: roamState.loading,
    lockedTag: roamState.lockedTag,
    lockedSeedSong: roamState.lockedSeedSong,
    autoLaunch: roamState.autoLaunch,
  }))

  useEffect(() => {
    const sync = () => {
      setStatus(prev => (
        prev.active === roamState.active &&
        prev.loading === roamState.loading &&
        prev.lockedTag === roamState.lockedTag &&
        prev.lockedSeedSong === roamState.lockedSeedSong &&
        prev.autoLaunch === roamState.autoLaunch
          ? prev
          : {
              active: roamState.active,
              loading: roamState.loading,
              lockedTag: roamState.lockedTag,
              lockedSeedSong: roamState.lockedSeedSong,
              autoLaunch: roamState.autoLaunch,
            }
      ))
    }
    sync()
    return subscribeRoamStatus(sync)
  }, [])

  return status
}

export const useRoamMetaVersion = (): number => {
  const [ver, setVer] = useState(roamState.metaVersion)
  useEffect(() => {
    const sync = () => {
      setVer(prev => (prev === roamState.metaVersion ? prev : roamState.metaVersion))
    }
    sync()
    return subscribeRoamStatus(sync)
  }, [])
  return ver
}
