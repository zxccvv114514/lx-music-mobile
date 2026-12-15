import { useEffect, useState } from 'react'
import type { RoamStatus } from './types'

type PlayMethod = LX.AppSetting['player.togglePlayMethod']

export interface RoamRuntimeState extends RoamStatus {
  savedPlayMethod: PlayMethod | null
}

export const roamState: RoamRuntimeState = {
  active: false,
  loading: false,
  savedPlayMethod: null,
}

const listeners = new Set<() => void>()

const emitChange = () => {
  for (const listener of listeners) {
    listener()
  }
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
  }))

  useEffect(() => {
    const sync = () => {
      setStatus(prev => (
        prev.active === roamState.active && prev.loading === roamState.loading
          ? prev
          : { active: roamState.active, loading: roamState.loading }
      ))
    }
    sync()
    return subscribeRoamStatus(sync)
  }, [])

  return status
}
