import { useEffect, useState } from 'react'
import { Image } from 'react-native'
import { getData, saveData } from '@/plugins/storage'
import playerState from '@/store/player/state'
import {
  downloadFile,
  existsFile,
  mkdir,
  picturesDirectoryPath,
  scanFile,
} from '@/utils/fs'
import { httpFetch } from '@/utils/request'
import { requestStoragePermission, toast } from '@/utils/tools'
import type { PictorialMode } from './types'

const PICTORIAL_MODE_KEY = '@roam_pictorial_mode_v2'

const PICTORIAL_MODE_ORDER: PictorialMode[] = ['balanced', 'anime', 'landscape', 'cover']

const PICTORIAL_MODE_LABELS: Record<PictorialMode, string> = {
  balanced: '均衡画报（二次元+风景）',
  anime: '纯二次元画报',
  landscape: '纯自然风景画报',
  cover: '专辑封面毛玻璃',
}

const ADESK_ANIME_CAT = '4e4d610cdf714d2966000003'
const ADESK_LANDSCAPE_CATS = ['4e4d610cdf714d2966000000', '4e4d610cdf714d2966000002']

const RECENT_URL_LIMIT = 35
const FETCH_TIMEOUT_MS = 5000

let currentMode: PictorialMode = 'balanced'
let modeLoaded = false
let activeDisplayUrl: string | null = null
let lastBalancedCategory: 'anime' | 'landscape' = Math.random() < 0.5 ? 'anime' : 'landscape'
let saveWallpaperPromise: Promise<void> | null = null

const animePool: string[] = []
const landscapePool: string[] = []
const recentUrls: string[] = []
const modeListeners = new Set<() => void>()

const emitModeChange = () => {
  for (const fn of modeListeners) fn()
}

export const getPictorialMode = (): PictorialMode => currentMode

export const getPictorialModeLabel = (mode: PictorialMode = currentMode): string => PICTORIAL_MODE_LABELS[mode]

export const ensurePictorialModeLoaded = async(): Promise<PictorialMode> => {
  if (modeLoaded) return currentMode
  modeLoaded = true
  try {
    const saved = await getData<PictorialMode>(PICTORIAL_MODE_KEY)
    if (saved && PICTORIAL_MODE_ORDER.includes(saved)) {
      currentMode = saved
      emitModeChange()
    }
  } catch {
    // 保持默认 balanced
  }
  return currentMode
}

export const cyclePictorialMode = () => {
  const idx = PICTORIAL_MODE_ORDER.indexOf(currentMode)
  const next = PICTORIAL_MODE_ORDER[(idx + 1) % PICTORIAL_MODE_ORDER.length]
  currentMode = next
  emitModeChange()
  void saveData(PICTORIAL_MODE_KEY, next).catch(() => {})
  toast(`画报模式：${PICTORIAL_MODE_LABELS[next]}`)
}

export const usePictorialMode = (): PictorialMode => {
  const [mode, setMode] = useState<PictorialMode>(currentMode)
  useEffect(() => {
    void ensurePictorialModeLoaded()
    const sync = () => {
      setMode(currentMode)
    }
    modeListeners.add(sync)
    sync()
    return () => {
      modeListeners.delete(sync)
    }
  }, [])
  return mode
}

export const setActivePictorialUrl = (url: string | null) => {
  activeDisplayUrl = url
}

export const getActivePictorialUrl = (): string | null => activeDisplayUrl

const withTimeout = async<T>(promise: Promise<T>, ms = FETCH_TIMEOUT_MS): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('pictorial timeout'))
    }, ms)
  })
  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const recordUsedUrl = (url: string) => {
  recentUrls.push(url)
  while (recentUrls.length > RECENT_URL_LIMIT) {
    recentUrls.shift()
  }
}

const fetchAdeskVerticalPool = async(catId: string): Promise<string[]> => {
  const skip = Math.floor(Math.random() * 12) * 30
  const url = `http://service.picasso.adesk.com/v1/vertical/category/${catId}/vertical?limit=30&order=hot&skip=${skip}`
  const req = httpFetch(url, {
    method: 'get',
    headers: {
      'User-Agent': 'picasso,170,windows',
    },
  })
  const { statusCode, body } = await withTimeout(req.promise as Promise<{ statusCode: number, body: any }>, 5000)
  if (statusCode !== 200 || !Array.isArray(body?.res?.vertical)) return []

  const urls: string[] = []
  for (const item of body.res.vertical) {
    const imgUrl: string = item?.wp || item?.img || ''
    if (imgUrl && /^https?:\/\//i.test(imgUrl)) {
      urls.push(imgUrl)
    }
  }
  return urls
}

const buildRedirectFallbackUrl = (category: 'anime' | 'landscape'): string => {
  const seed = `${Date.now()}_${Math.floor(Math.random() * 100000)}`
  if (category === 'anime') {
    return `https://t.alcy.cc/mp?r=${seed}`
  }
  const landscapeMirrors = [
    `https://t.alcy.cc/fj?r=${seed}`,
    `https://bing.img.run/rand_m.php?r=${seed}`,
    `https://bing.img.run/m.php?r=${seed}`,
  ]
  return landscapeMirrors[Math.floor(Math.random() * landscapeMirrors.length)]
}

const popFromCategoryPool = async(category: 'anime' | 'landscape'): Promise<string> => {
  const pool = category === 'anime' ? animePool : landscapePool
  if (pool.length < 4) {
    try {
      const catId = category === 'anime'
        ? ADESK_ANIME_CAT
        : ADESK_LANDSCAPE_CATS[Math.floor(Math.random() * ADESK_LANDSCAPE_CATS.length)]
      const fresh = await fetchAdeskVerticalPool(catId)
      for (const u of fresh) {
        if (!pool.includes(u) && !recentUrls.includes(u)) {
          pool.push(u)
        }
      }
    } catch {
      // 降级到直连随机图源
    }
  }

  if (pool.length > 0) {
    const idx = Math.floor(Math.random() * pool.length)
    const [picked] = pool.splice(idx, 1)
    if (picked) {
      recordUsedUrl(picked)
      return picked
    }
  }

  return buildRedirectFallbackUrl(category)
}

export const prefetchImageWithTimeout = async(url: string, timeoutMs = 5000): Promise<boolean> => {
  if (!url) return false
  try {
    const ok = await withTimeout(Image.prefetch(url), timeoutMs)
    return !!ok
  } catch {
    return false
  }
}

export const resolveNextPictorialUrl = async(mode: PictorialMode = currentMode): Promise<string | null> => {
  if (mode === 'cover') return null

  let category: 'anime' | 'landscape'
  if (mode === 'balanced') {
    // 严格 1:1 均衡交替 + 随机起始，确保无倾向混搭
    category = lastBalancedCategory === 'anime' ? 'landscape' : 'anime'
    lastBalancedCategory = category
  } else {
    category = mode
  }

  // 优先从主图池取并预加载校验，失败则自动切备用直连图源重试
  const primaryUrl = await popFromCategoryPool(category)
  if (await prefetchImageWithTimeout(primaryUrl, 5000)) {
    return primaryUrl
  }

  const fallbackUrl = buildRedirectFallbackUrl(category)
  if (await prefetchImageWithTimeout(fallbackUrl, 5000)) {
    return fallbackUrl
  }

  // 再尝试另一个国内直连镜像兜底
  const secondaryFallback = category === 'anime'
    ? `https://t.alcy.cc/moemp?r=${Date.now()}`
    : `https://bing.img.run/m.php?r=${Date.now()}`
  if (await prefetchImageWithTimeout(secondaryFallback, 4500)) {
    return secondaryFallback
  }

  return null
}

export const saveCurrentPictorialToGallery = async() => {
  if (saveWallpaperPromise) return saveWallpaperPromise
  const targetUrl = activeDisplayUrl ?? playerState.musicInfo.pic ?? null
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    toast('当前没有可保存的高清画报')
    return
  }

  const task = (async() => {
    try {
      const permission = await requestStoragePermission()
      if (permission === false) {
        toast('请先授予存储权限后再保存画报')
        return
      }

      const dir = `${picturesDirectoryPath}/LXMusicRoam`
      const dirExists = await existsFile(dir).catch(() => false)
      if (!dirExists) {
        await mkdir(dir)
      }

      const filePath = `${dir}/roam_${Date.now()}.jpg`
      const { promise } = downloadFile(targetUrl, filePath, {
        connectionTimeout: 10000,
        readTimeout: 15000,
      })
      const res = await promise
      if (res.statusCode >= 200 && res.statusCode < 400 && res.bytesWritten > 0) {
        await scanFile(filePath).catch(() => {})
        toast('✨ 高清画报已保存至系统相册')
      } else {
        toast('保存画报失败，请稍后重试')
      }
    } catch (err) {
      console.log('[roam] save wallpaper failed:', err)
      toast('保存画报失败，请检查存储权限或网络')
    }
  })()

  saveWallpaperPromise = task
  await task.finally(() => {
    if (saveWallpaperPromise === task) saveWallpaperPromise = null
  })
}
