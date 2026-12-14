import React, { useEffect, useMemo, useState } from 'react'
import { ThemeProvider } from './context/ThemeContext'
import { SettingsProvider, useSettings } from './context/SettingsContext'
import { detectBrowserLanguage } from './utils/i18n'
import ThemeToggle from './components/ThemeToggle'
import WeatherCard from './components/WeatherCard'
import WeatherChart from './components/WeatherChart'
import MosaicBlock from './components/MosaicBlock'
import ForecastBlock from './components/ForecastBlock'
import PrecipitationCard from './components/PrecipitationCard'
import WindCard from './components/WindCard'
import SunMoonCard from './components/SunMoonCard'
import SettingsPage from './components/SettingsPage'

import { fetchCurrentObservation, fetchHourly, fetchHourly7Day, fetchSunTimes, fetchPrecipHistoryDays, fetchMoonInfo, getNextMoonPhases } from './api/weather.js'
import { fetchTodayNormals, fetchMonthlyPrecipNormals } from './api/openMeteo.js'
import { formatDateTime, formatDecimal, formatDuration } from './utils/formatters'
import heroCover from '/header.jpeg'
import PullToRefresh from './components/ui/PullToRefresh'
import { Toaster } from './components/ui/sonner'
import { toast } from 'sonner'
import { Settings } from 'lucide-react'

function useInstallPrompt() {
  const [deferredPrompt, setDeferredPrompt] = useState(null)
  const [isInstalled, setIsInstalled] = useState(false)

  useEffect(() => {
    const handler = (e) => {
      e.preventDefault()
      setDeferredPrompt(e)
    }
    const installed = () => setIsInstalled(true)
    window.addEventListener('beforeinstallprompt', handler)
    window.addEventListener('appinstalled', installed)
    return () => {
      window.removeEventListener('beforeinstallprompt', handler)
      window.removeEventListener('appinstalled', installed)
    }
  }, [])

  const promptInstall = async () => {
    if (!deferredPrompt) return false
    deferredPrompt.prompt()
    const { outcome } = await deferredPrompt.userChoice
    setDeferredPrompt(null)
    return outcome === 'accepted'
  }

  return { canInstall: !!deferredPrompt && !isInstalled, promptInstall }
}

function formatWindDirection(deg) {
  if (deg == null) return '—'
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO']
  return dirs[Math.round(deg / 22.5) % 16]
}

function getParisStartOfDay(date) {
  const reference = date instanceof Date ? date : new Date(date)
  if (!(reference instanceof Date) || Number.isNaN(reference.getTime())) return null
  const parisInstant = new Date(reference.toLocaleString('en-US', { timeZone: 'Europe/Paris' }))
  if (Number.isNaN(parisInstant.getTime())) return null
  parisInstant.setHours(0, 0, 0, 0)
  return parisInstant
}

export default function App() {
  return (
    <ThemeProvider>
      <SettingsProvider>
        <AppContent />
      </SettingsProvider>
    </ThemeProvider>
  )
}

function AppContent() {
  const [currentPage, setCurrentPage] = useState('home') // 'home' | 'settings'
  const { settings, t } = useSettings()
  const locale = settings.language === 'auto' ? detectBrowserLanguage() : (settings.language === 'en' ? 'en-US' : 'fr-FR')
  const [current, setCurrent] = useState(null)
  const [hourly, setHourly] = useState([])
  const [sun, setSun] = useState(null)
  const [sunTomorrow, setSunTomorrow] = useState(null)
  const [moon, setMoon] = useState(null)
  const [hourly7d, setHourly7d] = useState([])
  const [dailyHistory, setDailyHistory] = useState([])
  const [dailyHistoryError, setDailyHistoryError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [lastUpdate, setLastUpdate] = useState(null)
  const [todayNormals, setTodayNormals] = useState(null)
  const [monthlyPrecipNormals, setMonthlyPrecipNormals] = useState(null)
  const [rainMtd, setRainMtd] = useState(null)
  const [rain7d, setRain7d] = useState(null)
  const [rain30d, setRain30d] = useState(null)
  const [rainLoading, setRainLoading] = useState(false)
  const [gustToday, setGustToday] = useState({ value: null, when: null })
  const [gust7d, setGust7d] = useState({ value: null, when: null })
  const [gust30d, setGust30d] = useState({ value: null, when: null })
  const [chartRange, setChartRange] = useState('day')

  const { canInstall, promptInstall } = useInstallPrompt()

  const refresh = async () => {
    try {
      setLoading(true)
      setRainLoading(true)
      setError(null)
      setDailyHistoryError(null)

      const historyPromise = fetchPrecipHistoryDays(30, { units: 'm' }).catch((err) => {
        console.error(err)
        setDailyHistoryError("Impossible de charger l'historique des précipitations sur 30 jours.")
        return null
      })

      const [curr, hours, hours7days, history] = await Promise.all([
        fetchCurrentObservation({ units: 'm' }),
        fetchHourly({ units: 'm' }),
        fetchHourly7Day({ units: 'm' }),
        historyPromise,
      ])
      setCurrent(curr)
      setHourly(hours)
      const series7d = Array.isArray(hours7days) ? hours7days : []
      setHourly7d(series7d)

      if (Array.isArray(history) && history.length) {
        const mappedHistory = history
          .map((entry) => {
            const ts = entry.date instanceof Date ? entry.date : new Date(entry.date)
            if (!(ts instanceof Date) || Number.isNaN(ts.getTime())) return null
            const baseTemp = entry.tempAvg ?? entry.tempMean ?? null
            const temp = baseTemp != null
              ? Number(baseTemp)
              : entry.tempHigh != null && entry.tempLow != null
                ? (Number(entry.tempHigh) + Number(entry.tempLow)) / 2
                : null
            const precipTotal = entry.precipTotal != null ? Number(entry.precipTotal) : 0
            const gustHigh = entry.gustHigh != null ? Number(entry.gustHigh) : null
            const gustHighTime = entry.gustHighTime instanceof Date
              ? entry.gustHighTime
              : (entry.date instanceof Date ? entry.date : null)
            return {
              ts,
              temp,
              tempMin: entry.tempLow != null ? Number(entry.tempLow) : null,
              tempMax: entry.tempHigh != null ? Number(entry.tempHigh) : null,
              humidity: entry.humidityAvg != null ? Number(entry.humidityAvg) : null,
              pressure: entry.pressureAvg != null ? Number(entry.pressureAvg) : null,
              precipTotal,
              precipAmount: precipTotal,
              gustHigh: Number.isFinite(gustHigh) ? gustHigh : null,
              gustHighTime: gustHighTime instanceof Date && !Number.isNaN(gustHighTime.getTime()) ? gustHighTime : null,
            }
          })
          .filter(Boolean)
          .sort((a, b) => a.ts - b.ts)

        const parisToday = getParisStartOfDay(new Date())
        const start30 = parisToday ? new Date(parisToday) : null
        if (start30) start30.setDate(start30.getDate() - 29)

        const history30d = start30
          ? mappedHistory.filter((entry) => {
              const dayStart = getParisStartOfDay(entry.ts)
              return dayStart && dayStart >= start30
            })
          : mappedHistory

        setDailyHistory(history30d)

        const sum30 = history30d.reduce((sum, entry) => sum + (Number(entry.precipTotal) || 0), 0)
        setRain30d(Number.isFinite(sum30) ? sum30 : null)

        const start7 = parisToday ? new Date(parisToday) : null
        if (start7) start7.setDate(start7.getDate() - 6)

        let rain7Sum = null
        let rainMtdSum = null
        if (start7) {
          rain7Sum = mappedHistory.reduce((sum, entry) => {
            const dayStart = getParisStartOfDay(entry.ts)
            if (!dayStart || dayStart < start7) return sum
            return sum + (Number(entry.precipTotal) || 0)
          }, 0)
        }
        if (parisToday) {
          const startOfMonth = new Date(parisToday)
          startOfMonth.setDate(1) // 1st of month
          rainMtdSum = mappedHistory.reduce((sum, entry) => {
            const dayStart = getParisStartOfDay(entry.ts)
            if (!dayStart || dayStart < startOfMonth) return sum
            return sum + (Number(entry.precipTotal) || 0)
          }, 0)
        }
        setRain7d(rain7Sum != null && Number.isFinite(rain7Sum) ? rain7Sum : null)
        setRainMtd(rainMtdSum != null && Number.isFinite(rainMtdSum) ? rainMtdSum : null)

        const gustFromHistory = (days) => {
          if (!parisToday) return { value: null, when: null }
          const start = new Date(parisToday)
          start.setDate(start.getDate() - (days - 1))
          let max = null
          let when = null
          mappedHistory.forEach((entry) => {
            const day = getParisStartOfDay(entry.ts)
            if (!day) return
            if (day < start) return
            const gust = Number(entry.gustHigh)
            if (!Number.isFinite(gust)) return
            if (max == null || gust > max) {
              max = gust
              when = entry.gustHighTime instanceof Date ? entry.gustHighTime : entry.ts
            }
          })
          return { value: max, when }
        }

        // Prefer exact 5-min timestamp from today's observations for gustToday
        let todayGust = { value: null, when: null }
        if (Array.isArray(hours) && hours.length) {
          for (const h of hours) {
            const g = Number(h?.windGust)
            if (Number.isFinite(g) && (todayGust.value == null || g > todayGust.value)) {
              todayGust = { value: g, when: h.ts instanceof Date ? h.ts : new Date(h.ts) }
            }
          }
        }
        setGustToday(todayGust.value != null ? todayGust : gustFromHistory(1))
        setGust7d(gustFromHistory(7))
        setGust30d(gustFromHistory(30))
      } else {
        setDailyHistory([])
        setRain30d(null)
        setRain7d(null)
        setGustToday({ value: null, when: null })
        setGust7d({ value: null, when: null })
        setGust30d({ value: null, when: null })
      }

      if (curr?.lat && curr?.lon) {
        try {
          const tomorrow = new Date()
          tomorrow.setDate(tomorrow.getDate() + 1)
          const [s, sTomorrow, m, normals, precipNormals] = await Promise.all([
            fetchSunTimes(curr.lat, curr.lon),
            fetchSunTimes(curr.lat, curr.lon, tomorrow),
            fetchMoonInfo(curr.lat, curr.lon),
            fetchTodayNormals(curr.lat, curr.lon),
            fetchMonthlyPrecipNormals(curr.lat, curr.lon),
          ])
          setSun(s)
          setSunTomorrow(sTomorrow)
          setMoon(m)
          setTodayNormals(normals)
          setMonthlyPrecipNormals(precipNormals)
        } catch (_) { /* ignore */ }
      }

      setLastUpdate(new Date())
      toast.success(t('app.updated'))

    } catch (e) {
      console.error(e)
      setError(e.message || t('app.unknownError'))
    } finally {
      setLoading(false)
      setRainLoading(false)
    }
  }

  useEffect(() => {
    refresh()
    const id = setInterval(refresh, 10 * 60 * 1000)
    return () => clearInterval(id)
  }, [])

  const windExtra = useMemo(() => {
    if (!current) return null
    const dir = formatWindDirection(current.windDir)
    const gust = current?.windGust != null ? `raf. ${Number(current.windGust).toFixed(1)} km/h` : null
    return [dir, gust].filter(Boolean).join(' • ')
  }, [current])

  const metricTrends = useMemo(() => {
    const empty = {
      temp: { diff: null },
      humidity: { diff: null },
      pressure: { diff: null },
    }

    const serverTrends = current?.trends1h
    const hasServerTrend =
      serverTrends &&
      (serverTrends.temp != null || serverTrends.humidity != null || serverTrends.pressure != null)

    if (hasServerTrend) {
      const toDiff = (val) => {
        const n = Number(val)
        return val != null && Number.isFinite(n) ? { diff: n } : { diff: null }
      }
      return {
        temp: toDiff(serverTrends.temp),
        humidity: toDiff(serverTrends.humidity),
        pressure: toDiff(serverTrends.pressure),
      }
    }

    if (!hourly || hourly.length < 2) return empty
    const last = hourly[hourly.length - 1]
    let prev = hourly[hourly.length - 2]
    for (let i = hourly.length - 2; i >= 0; i--) {
      const dt = (last.ts - hourly[i].ts) / (1000 * 60 * 60)
      if (dt >= 0.9 && dt <= 1.1) { prev = hourly[i]; break }
    }
    const compute = (key) => {
      const lastVal = last?.[key]
      const prevVal = prev?.[key]
      if (lastVal == null || prevVal == null) return { diff: null }
      const nLast = Number(lastVal)
      const nPrev = Number(prevVal)
      if (!Number.isFinite(nLast) || !Number.isFinite(nPrev)) return { diff: null }
      return { diff: nLast - nPrev, last: nLast, prev: nPrev }
    }
    return {
      temp: compute('temp'),
      humidity: compute('humidity'),
      pressure: compute('pressure'),
    }
  }, [current, hourly])

  const metricExtremes = useMemo(() => {
    const init = () => ({ minValue: null, minTime: null, maxValue: null, maxTime: null })
    const stats = {
      temp: init(),
      humidity: init(),
      pressure: init(),
    }
    if (!hourly || hourly.length === 0) return stats

    const toNumber = (val) => {
      if (val === undefined || val === null) return null
      const num = Number(val)
      return Number.isFinite(num) ? num : null
    }
    const updateMin = (bucket, val, time) => {
      if (val == null) return
      if (bucket.minValue == null || val < bucket.minValue) {
        bucket.minValue = val
        bucket.minTime = time
      }
    }
    const updateMax = (bucket, val, time) => {
      if (val == null) return
      if (bucket.maxValue == null || val > bucket.maxValue) {
        bucket.maxValue = val
        bucket.maxTime = time
      }
    }

    for (const entry of hourly) {
      const ts = entry.ts instanceof Date ? entry.ts : new Date(entry.ts)
      const tempVal = toNumber(entry?.temp)
      updateMin(stats.temp, tempVal, ts)
      updateMax(stats.temp, tempVal, ts)

      const humidityVal = toNumber(entry?.humidity)
      updateMin(stats.humidity, humidityVal, ts)
      updateMax(stats.humidity, humidityVal, ts)

      const pressureVal = toNumber(entry?.pressure)
      updateMin(stats.pressure, pressureVal, ts)
      updateMax(stats.pressure, pressureVal, ts)

      const pressureMin = toNumber(entry?.pressureMin)
      updateMin(stats.pressure, pressureMin, ts)
      const pressureMax = toNumber(entry?.pressureMax)
      updateMax(stats.pressure, pressureMax, ts)
    }

    return stats
  }, [hourly])

  const sunSummary = useMemo(() => {
    if (!sun?.sunrise || !sun?.sunset) {
      return {
        progressPct: 0,
        label: t('sun.night'),
        tone: 'bg-muted text-secondary-foreground border border-border',
        lengthLabel: '—',
      }
    }

    const sunrise = new Date(sun.sunrise)
    const sunset = new Date(sun.sunset)
    const now = new Date()
    const totalMs = Math.max(0, sunset.getTime() - sunrise.getTime())
    const elapsedMs = Math.min(Math.max(now.getTime() - sunrise.getTime(), 0), totalMs)
    const progressPct = totalMs === 0 ? 0 : (elapsedMs / totalMs) * 100

    const totalHours = totalMs / (60 * 60 * 1000)
    const hours = Math.floor(totalHours)
    const minutes = Math.round((totalHours - hours) * 60)
    const lengthLabel = isFinite(totalHours) ? `${hours}h${String(minutes).padStart(2, '0')}` : '—'

    // Get current hour in Paris timezone for proper label
    const parisHour = parseInt(now.toLocaleTimeString(locale, { hour: '2-digit', hour12: false, timeZone: 'Europe/Paris' }), 10)

    let label = t('sun.night')
    let tone = 'bg-muted text-secondary-foreground border border-border'

    if (now < sunrise) {
      // Before sunrise
      label = t('sun.beforeSunrise')
      tone = 'bg-muted text-muted-foreground border border-border'
    } else if (now >= sunset) {
      // After sunset
      label = t('sun.night')
      tone = 'bg-muted text-muted-foreground border border-border'
    } else if (parisHour < 12) {
      // Morning (before noon)
      label = t('sun.morning')
      tone = 'bg-chart-1/10 text-chart-1 border border-chart-1/20'
    } else if (parisHour < 17) {
      // Afternoon (12h - 17h)
      label = t('sun.afternoon')
      tone = 'bg-chart-2/10 text-chart-2 border border-chart-2/20'
    } else {
      // Evening (17h until sunset)
      label = t('sun.evening')
      tone = 'bg-chart-3/10 text-chart-3 border border-chart-3/20'
    }

    return { progressPct: Math.min(Math.max(progressPct, 0), 100), label, tone, lengthLabel }
  }, [sun, t])

  const moonNextPhases = useMemo(() => getNextMoonPhases(new Date()), [moon])
  const moonCycle = useMemo(() => {
    const raw = typeof moon?.phaseValue === 'number' ? moon.phaseValue : null
    if (raw == null || Number.isNaN(raw)) return { progressPct: null, label: null }
    const normalized = raw <= 1 ? (raw * 360) : ((raw % 360) + 360) % 360
    const progressPct = (normalized / 360) * 100
    const label = normalized < 180 ? t('moon.waxing') : t('moon.waning')
    return { progressPct, label }
  }, [moon, t])

  // Precipitation aggregates
  const precipAgg = useMemo(() => {
    const arr = Array.isArray(hourly) ? hourly : []
    if (arr.length === 0) return { sinceMidnight: 0, last24: 0, eventHours: 0, eventSum: 0 }

    let sinceMidnight = 0
    arr.forEach((entry) => {
      const total = Number(entry?.precipTotal)
      if (Number.isFinite(total) && total > sinceMidnight) {
        sinceMidnight = total
      }
    })

    let startIdx = null
    let endIdx = arr.length - 1
    let rainEventStarted = false
    let lastRainTs = null
    const MAX_DRY_MINUTES = 45 // Tolérance sans précipitations avant de considérer l'épisode terminé
    
    for (let i = arr.length - 1; i >= 0; i--) {
      const p = Number(arr[i]?.precip) || 0
      const pointTs = new Date(arr[i].ts).getTime()
      
      if (p > 0) { 
        startIdx = i 
        rainEventStarted = true
        lastRainTs = pointTs
      } else if (rainEventStarted) {
        const dryDurationMs = lastRainTs - pointTs
        if (dryDurationMs > MAX_DRY_MINUTES * 60 * 1000) {
          break
        }
      }
    }

    let eventSum = 0
    let eventHours = 0
    if (startIdx !== null) {
      for (let i = startIdx; i <= endIdx; i++) {
        eventSum += Number(arr[i]?.precip) || 0
      }
      let durationMs = Math.max(0, new Date(arr[endIdx].ts) - new Date(arr[startIdx].ts))
      let bucketMs = 5 * 60 * 1000
      if (startIdx > 0) {
        bucketMs = Math.max(1, new Date(arr[startIdx].ts) - new Date(arr[startIdx - 1].ts))
      } else if (endIdx + 1 < arr.length) {
        bucketMs = Math.max(1, new Date(arr[endIdx + 1].ts) - new Date(arr[endIdx].ts))
      }
      durationMs += bucketMs
      eventHours = durationMs / (60 * 60 * 1000)
    }

    return { sinceMidnight, last24: sinceMidnight, eventHours, eventSum }
  }, [hourly])

  const hasHourlyData = Boolean(hourly && hourly.length)
  const lastHourlyPoint = hasHourlyData ? hourly[hourly.length - 1] : null
  const measuredRate = Number.isFinite(Number(current?.precip1h)) ? Number(current.precip1h) : null
  const fallbackRateRaw = lastHourlyPoint != null ? Number(lastHourlyPoint.precip) : null
  const fallbackRate = Number.isFinite(fallbackRateRaw) ? fallbackRateRaw : null
  const displayPrecipRate = measuredRate != null ? measuredRate : fallbackRate
  const isRaining = ((Number(current?.precip1h) || 0) > 0) || ((Number(lastHourlyPoint?.precip) || 0) > 0)
  const eventDurationHours = precipAgg.eventHours || 0
  const statusDescription = !hasHourlyData
    ? t('chart.loading')
    : isRaining
      ? (eventDurationHours > 0.1
        ? `${t('precip.activeEvent')} ${formatDuration(eventDurationHours)}.`
        : t('precip.status.detected'))
      : t('precip.status.noRainDesc')
  const lastRadarLabel = lastHourlyPoint?.ts
    ? new Date(lastHourlyPoint.ts).toLocaleString(locale, { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' })
    : null
  const precipStatusCard = useMemo(() => {
    const base = {
      variant: isRaining ? 'wet' : 'dry',
      title: isRaining ? t('precip.ongoing') : t('precip.title'),
      headline: isRaining ? t('precip.status.wet') + ' 🌧️' : t('precip.status.dry'),
      description: statusDescription,
      lastRadar: lastRadarLabel,
      todayTotal: hasHourlyData ? formatDecimal(precipAgg.last24, locale) : null,
      rateValue: displayPrecipRate != null ? formatDecimal(displayPrecipRate, locale) : null,
      rateUnit: displayPrecipRate != null ? 'mm/h' : null,
      metrics: [],
    }

    if (!isRaining) return base

    const durationLabel = formatDuration(eventDurationHours)
    const eventTotal = formatDecimal(precipAgg.eventSum, locale) ?? (locale === 'en-US' ? '0.0' : '0,0')

    return {
      ...base,
      metrics: [
        {
          id: 'duration',
          label: t('precip.eventDuration'),
          value: durationLabel,
          helper: t('precip.eventDurationHelper') || 'Depuis la détection des premières gouttes',
        },
        {
          id: 'total',
          label: t('precip.eventTotal'),
          value: eventTotal,
          unit: 'mm',
          helper: t('precip.eventTotalHelper') || 'Accumulation sur cet épisode',
        },
      ],
    }
  }, [isRaining, statusDescription, lastRadarLabel, displayPrecipRate, eventDurationHours, precipAgg.eventSum, precipAgg.last24, hasHourlyData, locale, t])

  const rainSummaryCards = useMemo(() => {
    return [
      {
        key: '7d',
        badge: t('precip.cum7d'),
        value: rain7d != null ? formatDecimal(rain7d) : null,
        helper: t('precip.last7days'),
      },
      {
        key: 'month',
        badge: t('precip.cumMonth', 'Ce mois'),
        value: rainMtd != null ? formatDecimal(rainMtd, locale) : null,
      },
      {
        key: '30d',
        badge: t('precip.cum30d'),
        value: rain30d != null ? formatDecimal(rain30d) : null,
        helper: t('precip.last30days'),
      },
    ]
  }, [rainMtd, rain7d, rain30d, locale, t])

  const chartData = useMemo(() => {
    if (chartRange === 'day') return hourly
    if (chartRange === '7d') return hourly7d
    if (chartRange === '30d') return dailyHistory
    return hourly
  }, [chartRange, hourly, hourly7d, dailyHistory])

  const chartIsLoading = useMemo(() => {
    if (chartRange === '30d') return rainLoading && dailyHistory.length === 0
    if (chartRange === '7d') return loading && hourly7d.length === 0
    return loading && hourly.length === 0
  }, [chartRange, rainLoading, dailyHistory, loading, hourly7d, hourly])

  const chartErrorMessage = chartRange === '30d' ? dailyHistoryError : null
  const displayUpdateTs = current?.ts instanceof Date && !Number.isNaN(current.ts.getTime())
    ? current.ts
    : lastUpdate
  const isStaleData = Boolean(
    displayUpdateTs instanceof Date &&
    (Date.now() - displayUpdateTs.getTime()) > 30 * 60 * 1000
  )

  // Render settings page if on settings
  if (currentPage === 'settings') {
    return <SettingsPage onBack={() => setCurrentPage('home')} />
  }

  return (
    <div className="min-h-screen bg-background text-foreground transition-colors duration-300">
      <header className="px-0 sm:px-4 pt-0 sm:pt-6">
        <div className="mx-auto container-max">
          <div className="relative overflow-hidden sm:rounded-[2.5rem] shadow-lg group h-[220px] sm:h-[280px] lg:h-[320px] bg-slate-900 border-b sm:border border-white/10">
            {/* Dynamic Banner Image */}
            <img
              src={heroCover}
              alt="Couverture Le Barobiou"
              className="absolute inset-0 h-full w-full object-cover opacity-90 transition-transform duration-1000 ease-out group-hover:scale-105"
              loading="lazy"
            />
            
            {/* Cinema Gradients */}
            <div className="absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />
            <div className="absolute inset-x-0 top-0 h-1/3 bg-gradient-to-b from-black/40 to-transparent" />

            {/* Content Container (with Safe Area for PWAs) */}
            <div className="absolute inset-0 flex flex-col justify-between p-5 sm:p-8 lg:p-10" style={{ paddingTop: 'max(1.5rem, env(safe-area-inset-top))' }}>
               
               {/* Top Bar: Settings & Install */}
               <div className="flex justify-end gap-3 w-full">
                 {canInstall && (
                    <button
                      onClick={promptInstall}
                      className="rounded-full bg-black/20 px-4 py-2 sm:px-5 sm:py-2.5 text-[10px] sm:text-xs font-bold text-white uppercase tracking-wider backdrop-blur-md border border-white/10 transition-all hover:bg-black/40 hover:scale-105 active:scale-95 shadow-sm"
                    >
                      {t('app.install')}
                    </button>
                  )}
                  <button
                    onClick={() => setCurrentPage('settings')}
                    className="flex justify-center items-center rounded-full bg-black/20 p-2.5 sm:p-3 text-white backdrop-blur-md border border-white/10 transition-all hover:bg-black/40 hover:scale-105 active:scale-95 shadow-sm"
                    title={t('settings.title')}
                  >
                    <Settings className="size-5 sm:size-6 transition-transform duration-500 hover:rotate-90" />
                  </button>
               </div>

               {/* Bottom Bar: App Name & Pulse Status */}
               <div className="flex flex-col gap-1 sm:gap-2">
                  <h1 className="text-5xl sm:text-6xl lg:text-7xl font-black tracking-tighter text-white drop-shadow-xl translate-y-1 sm:translate-y-2 group-hover:translate-y-0 transition-transform duration-700 ease-out">
                    Le Barobiou<span className="text-primary opacity-90">.</span>
                  </h1>
                  <div className="flex flex-wrap items-center gap-2 text-[10px] sm:text-[11px] font-bold uppercase tracking-widest text-white/80 drop-shadow-md pb-1 sm:pb-0">
                    <span className="relative flex h-2 w-2">
                      {!isStaleData && (
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                      )}
                      <span
                        className={`relative inline-flex rounded-full h-2 w-2 ${
                          isStaleData
                            ? 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.8)]'
                            : 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.8)]'
                        }`}
                      ></span>
                    </span>
                    <span>{t('app.lastUpdate')} : {formatDateTime(displayUpdateTs, locale)}</span>
                    {isStaleData && (
                      <span className="rounded-full bg-amber-500/20 border border-amber-400/40 px-2 py-0.5 text-[9px] text-amber-200">
                        {t('app.staleData')}
                      </span>
                    )}
                  </div>
               </div>
            </div>
          </div>
        </div>
      </header>

      <PullToRefresh onRefresh={refresh} isRefreshing={loading}>
        <main className="mx-auto container-max px-4 pb-6 sm:pb-8">


          {error && (
            <div className="mb-4 p-3 rounded-xl bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900/30 text-sm">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {(settings.blocOrder || ['weatherCards', 'precipitation', 'wind', 'sunMoon', 'chart']).map(key => {
              if (key === 'weatherCards' && settings.blocs.weatherCards) {
                return (
                  <React.Fragment key={key}>
                    <WeatherCard
                      type="temperature"
                      title={t('weather.temperature')}
                      value={current?.temp ?? null}
                      unit="°C"
                      trendDiff={metricTrends.temp?.diff ?? null}
                      trendUnit="°C"
                      trendLabel={t('weather.trend')}
                      minValue={metricExtremes.temp?.minValue}
                      minTime={metricExtremes.temp?.minTime}
                      normalMin={todayNormals?.tmin}
                      maxValue={metricExtremes.temp?.maxValue}
                      maxTime={metricExtremes.temp?.maxTime}
                      normalMax={todayNormals?.tmax}
                    />
                    <WeatherCard
                      type="humidity"
                      title={t('weather.humidity')}
                      value={current?.humidity}
                      unit="%"
                      trendDiff={metricTrends.humidity?.diff ?? null}
                      trendUnit="%"
                      trendLabel={t('weather.trend')}
                      minValue={metricExtremes.humidity?.minValue}
                      minTime={metricExtremes.humidity?.minTime}
                      maxValue={metricExtremes.humidity?.maxValue}
                      maxTime={metricExtremes.humidity?.maxTime}
                    />
                    <WeatherCard
                      type="pressure"
                      title={t('weather.pressure')}
                      value={current?.pressure ?? null}
                      unit="hPa"
                      trendDiff={metricTrends.pressure?.diff ?? null}
                      trendUnit="hPa"
                      trendLabel={t('weather.trend')}
                      minValue={metricExtremes.pressure?.minValue}
                      minTime={metricExtremes.pressure?.minTime}
                      maxValue={metricExtremes.pressure?.maxValue}
                      maxTime={metricExtremes.pressure?.maxTime}
                    />
                  </React.Fragment>
                )
              }
              if (key === 'forecast' && settings.blocs.forecast) {
                return (
                  <div key={key} className="col-span-full">
                    <ForecastBlock lat={current?.lat} lon={current?.lon} lastUpdate={lastUpdate} />
                  </div>
                )
              }
              if (key === 'precipitation' && settings.blocs.precipitation) {
                return (
                  <PrecipitationCard
                    key={key}
                    loading={rainLoading}
                    statusCard={precipStatusCard}
                    summaryCards={rainSummaryCards}
                    monthlyNormals={monthlyPrecipNormals}
                    currentMonthPrecip={rainMtd}
                    lastUpdate={lastUpdate}
                  />
                )
              }
              if (key === 'wind' && settings.blocs.wind) {
                return (
                  <WindCard
                    key={key}
                    current={current}
                    windExtra={windExtra}
                    gustToday={gustToday}
                    gust7d={gust7d}
                    gust30d={gust30d}
                  />
                )
              }
              if (key === 'sunMoon' && settings.blocs.sunMoon) {
                return (
                  <SunMoonCard
                    key={key}
                    sun={sun}
                    sunSummary={sunSummary}
                    sunTomorrow={sunTomorrow}
                    moon={moon}
                    moonCycle={moonCycle}
                    moonNextPhases={moonNextPhases}
                  />
                )
              }
              if (key === 'chart' && settings.blocs.chart) {
                return (
                  <div key={key} className="col-span-1 sm:col-span-2 lg:col-span-3 mt-2">
                    <WeatherChart
                      data={chartData}
                      range={chartRange}
                      onRangeChange={setChartRange}
                      loading={chartIsLoading}
                      error={chartErrorMessage}
                      chartSettings={settings.chart}
                    />
                  </div>
                )
              }
              if (key === 'mosaic' && settings.blocs.mosaic) {
                return (
                  <MosaicBlock
                    key={key}
                    hourly={hourly}
                    hourly7d={hourly7d}
                    dailyHistory={dailyHistory}
                    minLoading={loading}
                    historyLoading={rainLoading}
                    error={chartErrorMessage}
                  />
                )
              }
              return null
            })}
          </div>

          {loading && (
            <div className="fixed bottom-20 left-1/2 -translate-x-1/2 px-4 py-2 rounded-full bg-slate-900/80 dark:bg-white/10 text-white text-sm backdrop-blur-md shadow-lg border border-white/10 z-50">
              {t('app.loading')}
            </div>
          )}
        </main>
      </PullToRefresh>

      <footer className="mx-auto container-max px-4 py-8 flex flex-col items-center gap-6">
        <div className="flex items-center gap-4">
          <ThemeToggle />
          <button
            onClick={() => setCurrentPage('settings')}
            className="h-10 flex items-center gap-2 px-5 rounded-full bg-card hover:bg-muted text-foreground transition-all shadow-sm border border-border active:scale-95"
            aria-label={t('settings.title')}
          >
            <Settings className="size-4 text-secondary-foreground" />
            <span className="text-xs font-medium">{t('settings.title')}</span>
          </button>
        </div>
        <p className="text-center text-xs text-muted-foreground">{t('app.footer')} — © {new Date().getFullYear()}</p>
      </footer>
      <Toaster position="top-center" />
    </div>
  )
}
