import { useEffect, useState } from 'react'
import { getData, saveData } from '@/plugins/storage'
import { httpFetch } from '@/utils/request'
import type { RoamWeatherInfo, WeatherKind } from './types'

const WEATHER_STORAGE_KEY = '@roam_weather_v2'
const WEATHER_TTL_MS = 2 * 60 * 60 * 1000
const WEATHER_TIMEOUT_MS = 4000

const isLateNightNow = (date = new Date()): boolean => {
  const mins = date.getHours() * 60 + date.getMinutes()
  return mins >= 22 * 60 + 30 || mins <= 5 * 60 + 30
}

export const createTimeFallbackWeather = (): RoamWeatherInfo => {
  if (isLateNightNow()) {
    return {
      kind: 'night',
      label: '🌙 夜深了 · 漫游陪伴',
      updatedAt: Date.now(),
    }
  }
  return {
    kind: 'clear',
    label: '✨ 漫游陪伴',
    updatedAt: Date.now(),
  }
}

let cachedWeather: RoamWeatherInfo | null = null
let inflightPromise: Promise<RoamWeatherInfo> | null = null

const withTimeout = async<T>(promise: Promise<T>, ms = WEATHER_TIMEOUT_MS): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('weather timeout'))
    }, ms)
  })
  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const mapWmoWeatherCode = (code: number, city?: string): RoamWeatherInfo => {
  let kind: WeatherKind
  let label: string

  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || (code >= 95 && code <= 99)) {
    kind = 'rain'
    label = '🌧️ 今日有雨 · 漫游陪伴'
  } else if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    kind = 'snow'
    label = '❄️ 今日有雪 · 漫游陪伴'
  } else if (isLateNightNow()) {
    kind = 'night'
    label = '🌙 夜深了 · 漫游陪伴'
  } else {
    kind = 'clear'
    label = '✨ 今日晴朗 · 漫游陪伴'
  }

  return {
    kind,
    label,
    city,
    updatedAt: Date.now(),
  }
}

const fetchIpCoords = async(): Promise<{ lat: number, lon: number, city?: string } | null> => {
  const endpoints = [
    'https://ipwho.is/',
    'https://ipapi.co/json/',
  ]
  for (const url of endpoints) {
    try {
      const req = httpFetch(url, { method: 'get' })
      const { statusCode, body } = await withTimeout(req.promise as Promise<{ statusCode: number, body: any }>, 3500)
      if (statusCode === 200 && body) {
        const lat = Number(body.latitude)
        const lon = Number(body.longitude)
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          return {
            lat,
            lon,
            city: typeof body.city === 'string' ? body.city : undefined,
          }
        }
      }
    } catch {
      // 尝试下一个 IP 地理接口
    }
  }
  return null
}

const fetchRemoteWeather = async(): Promise<RoamWeatherInfo> => {
  try {
    const loc = await fetchIpCoords()
    if (!loc) return createTimeFallbackWeather()

    const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&current_weather=true`
    const req = httpFetch(url, { method: 'get' })
    const { statusCode, body } = await withTimeout(req.promise as Promise<{ statusCode: number, body: any }>, 4000)
    const code = Number(body?.current_weather?.weathercode)
    if (statusCode === 200 && Number.isFinite(code)) {
      return mapWmoWeatherCode(code, loc.city)
    }
  } catch {
    // 静默降级为时间昼夜模式
  }
  return createTimeFallbackWeather()
}

export const getRoamWeather = async(): Promise<RoamWeatherInfo> => {
  const now = Date.now()
  if (cachedWeather && now - cachedWeather.updatedAt < WEATHER_TTL_MS) {
    return cachedWeather
  }

  if (inflightPromise) return inflightPromise

  inflightPromise = (async() => {
    try {
      const saved = await getData<RoamWeatherInfo>(WEATHER_STORAGE_KEY).catch(() => null)
      if (saved && typeof saved.updatedAt === 'number' && now - saved.updatedAt < WEATHER_TTL_MS) {
        cachedWeather = saved
        return saved
      }
      const fresh = await fetchRemoteWeather()
      cachedWeather = fresh
      void saveData(WEATHER_STORAGE_KEY, fresh).catch(() => {})
      return fresh
    } finally {
      inflightPromise = null
    }
  })()

  return inflightPromise
}

export const useRoamWeather = (): RoamWeatherInfo => {
  const [weather, setWeather] = useState<RoamWeatherInfo>(() => cachedWeather ?? createTimeFallbackWeather())

  useEffect(() => {
    let mounted = true
    void getRoamWeather().then(info => {
      if (mounted) setWeather(info)
    })
    return () => {
      mounted = false
    }
  }, [])

  return weather
}
