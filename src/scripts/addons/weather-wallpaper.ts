import { applyBackground, backgroundsInit, setBackgroundApplyHold } from '../features/backgrounds/index.ts'
import { minutator, userDate } from '../shared/time.ts'
import { storage } from '../storage.ts'

import type { BackgroundImage } from '../../types/shared.ts'
import type { LastWeather } from '../../types/local.ts'

type WeatherBucket = 'clear-day' | 'clear-night' | 'overcast' | 'rain'

interface BucketCache {
    fetchedAt: number
    images: BackgroundImage[]
}

interface WeatherWallpaperCache {
    version: number
    buckets: Partial<Record<WeatherBucket, BucketCache>>
    picks: Partial<Record<WeatherBucket, string>>
    pickDay: string
}

export const RAIN_CONDITIONS = new Set(['lightrain', 'sunnyrain', 'rain', 'thunderstorm'])

const CLEAR_CONDITIONS = new Set(['clearsky', 'fewclouds'])
const CACHE_KEY = 'bonjourr-addon-weather-wallpapers'
const CACHE_VERSION = 3
const CACHE_TTL_MS = 12 * 60 * 60 * 1000
const FETCH_RETRY_MS = 5 * 60 * 1000
const BUCKET_LABEL: Record<WeatherBucket, string> = {
    'clear-day': '晴昼',
    'clear-night': '晴夜',
    overcast: '阴',
    rain: '雨',
}
const BUCKET_QUERY: Record<WeatherBucket, string> = {
    'clear-day': 'sunny landscape blue sky',
    'clear-night': 'starry night sky landscape',
    overcast: 'overcast gray sky landscape',
    rain: 'rainy street wet pavement',
}
const BUCKET_HINTS: Record<WeatherBucket, string[]> = {
    'clear-day': ['sunlight', 'sunny', 'sun-shin', 'blue-sky', 'clear-blue'],
    'clear-night': ['night', 'star', 'moon', 'milky'],
    overcast: ['overcast', 'cloudy', 'gray', 'grey', 'fog', 'mist'],
    rain: ['rain', 'rainy'],
}
const BUCKET_REJECT: Record<WeatherBucket, string[]> = {
    'clear-day': ['night', 'rain', 'fog', 'mist', 'overcast', 'cloudy', 'black-and-white'],
    'clear-night': ['daytime', 'sunny', 'blue-sky', 'rain'],
    overcast: ['sunny', 'sunlight', 'night', 'rain', 'blue-sky'],
    rain: ['sunny', 'blue-sky'],
}

const BOOT_CLASS = 'addon-weather-boot'
const BOOT_TIMEOUT_MS = 5000

let mounted = false
let following = false
let applySeq = 0
let appliedUrl = ''
let statusText = ''
let seenCondition = ''
let fetchFailedAt = 0
let lastWeather: LastWeather | undefined
let refreshTimer: ReturnType<typeof setTimeout> | undefined
let bootTimeout: ReturnType<typeof setTimeout> | undefined
let bootHold = false

holdWeatherBoot()

export function mountWeatherWallpaper(): void {
    if (mounted) {
        return
    }

    mounted = true
    bindWeatherWallpaper()
}

export function setWeatherWallpaperFollow(next: boolean): void {
    if (next) {
        following = true
        void syncWeatherWallpaper()
        return
    }

    if (!following) {
        return
    }

    following = false
    applySeq++
    setStatus('')
    void showUserWallpaper()
}

export function getWeatherWallpaperStatus(): string {
    return statusText
}

export function weatherWallpaperBooting(): boolean {
    return bootHold
}

// The icon is missing when the weather widget is hidden, so use the last known weather
export function currentWeatherCondition(): string {
    const iconId = document.querySelector('.weather-icon')?.id ?? ''
    return iconId.split('-').at(-1) || lastWeather?.icon_id || ''
}

function bindWeatherWallpaper(): void {
    const media = document.getElementById('background-media')
    const wrapper = document.getElementById('background-wrapper')

    if (media) {
        const mediaObserver = new MutationObserver(() => {
            if (following && appliedUrl && !sameWallpaper(currentWallpaperUrl(), appliedUrl)) {
                scheduleSync()
            }
        })
        mediaObserver.observe(media, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['style', 'class'],
        })
    }

    // Changing the background type in settings would hide the weather image behind a solid color
    if (wrapper) {
        const typeObserver = new MutationObserver(() => {
            if (following && appliedUrl && wrapper.dataset.type !== 'images') {
                wrapper.dataset.type = 'images'
            }
        })
        typeObserver.observe(wrapper, { attributes: true, attributeFilter: ['data-type'] })
    }

    // Catches sunrise, sunset and waking up from sleep
    globalThis.setInterval(() => {
        void syncWeatherWallpaper()
    }, 60_000)

    document.addEventListener('visibilitychange', () => {
        void syncWeatherWallpaper()
    })

    globalThis.addEventListener('online', () => {
        fetchFailedAt = 0
        void syncWeatherWallpaper()
    })
}

function scheduleSync(): void {
    globalThis.clearTimeout(refreshTimer)
    refreshTimer = globalThis.setTimeout(() => {
        void syncWeatherWallpaper()
    }, 180)
}

async function syncWeatherWallpaper(): Promise<void> {
    if (!following || (document.hidden && !bootHold)) {
        return
    }

    const seq = ++applySeq
    await refreshLastWeather()
    if (seq !== applySeq) {
        return
    }

    const condition = currentWeatherCondition()
    if (condition !== seenCondition) {
        seenCondition = condition
        document.dispatchEvent(new Event('addon-weather-condition'))
    }

    const bucket = resolveBucket(condition)
    if (!bucket) {
        setStatus('跟随天气：等待天气')
        await showUserWallpaper()
        return
    }

    const image = await pickBucketImage(bucket)
    if (seq !== applySeq) {
        return
    }

    const alreadyShown = !!image && sameWallpaper(currentWallpaperUrl(), image.urls.full)
    const available = !!image && (alreadyShown || await preloadImage(image.urls.full))
    if (seq !== applySeq) {
        return
    }

    if (!image || !available) {
        setStatus(`跟随天气：${BUCKET_LABEL[bucket]} · 素材暂时不可用`)
        await showUserWallpaper()
        return
    }

    setBackgroundApplyHold(true)
    appliedUrl = image.urls.full
    document.getElementById('background-wrapper')?.setAttribute('data-type', 'images')

    if (!alreadyShown) {
        applyBackground(image, 'full', undefined, true)
    }

    setStatus(`跟随天气：${BUCKET_LABEL[bucket]}`)
    releaseWeatherBoot()
}

// Gives the background back to Bonjourr, either because following stopped or nothing can be shown
async function showUserWallpaper(): Promise<void> {
    const needsReload = bootHold || appliedUrl !== ''
    appliedUrl = ''
    setBackgroundApplyHold(false)

    if (needsReload) {
        try {
            const sync = await storage.sync.get()
            const local = await storage.local.get()

            // A weather image was applied while storage was loading
            if (appliedUrl) {
                return
            }

            backgroundsInit(sync, local)
        } catch {
            // The current wallpaper stays if storage is unavailable.
        }
    }

    releaseWeatherBoot()
}

async function refreshLastWeather(): Promise<void> {
    try {
        const local = await storage.local.get('lastWeather')
        lastWeather = local.lastWeather
    } catch {
        lastWeather = undefined
    }
}

function resolveBucket(condition: string): WeatherBucket | null {
    if (!condition) {
        return null
    }

    if (RAIN_CONDITIONS.has(condition)) {
        return 'rain'
    }

    if (CLEAR_CONDITIONS.has(condition)) {
        return isNighttime() ? 'clear-night' : 'clear-day'
    }

    return 'overcast'
}

// Compares times of day, because the stored sunrise and sunset can be from a previous day
function isNighttime(): boolean {
    const now = minutator(userDate())
    let rise = 6 * 60
    let set = 18 * 60

    if (lastWeather?.sunrise && lastWeather.sunset) {
        rise = minutator(new Date(lastWeather.sunrise))
        set = minutator(new Date(lastWeather.sunset))
    }

    return rise < set ? now < rise || now >= set : now >= set && now < rise
}

async function pickBucketImage(bucket: WeatherBucket): Promise<BackgroundImage | null> {
    const cache = readCache()
    const cached = cache.buckets[bucket]
    const fresh = !!cached && cached.images.length > 0 && Date.now() - cached.fetchedAt < CACHE_TTL_MS
    let images = cached?.images ?? []
    let changed = false

    if (!fresh && Date.now() - fetchFailedAt > FETCH_RETRY_MS) {
        const fetched = await fetchBucketImages(bucket)
        if (fetched.length > 0) {
            images = fetched
            cache.buckets[bucket] = { fetchedAt: Date.now(), images }
            changed = true
        } else {
            fetchFailedAt = Date.now()
        }
    }

    if (images.length === 0) {
        return null
    }

    const day = new Date().toDateString()
    if (cache.pickDay !== day) {
        cache.pickDay = day
        cache.picks = {}
        changed = true
    }

    const previous = cache.picks[bucket]
    const chosen = images.find((image) => image.urls.full === previous) ?? images[dayIndex(day, bucket, images.length)]
    if (chosen.urls.full !== previous) {
        cache.picks[bucket] = chosen.urls.full
        changed = true
    }

    if (changed) {
        writeCache(cache)
    }

    return chosen
}

async function fetchBucketImages(bucket: WeatherBucket): Promise<BackgroundImage[]> {
    const pixelRatio = Math.min(2, globalThis.devicePixelRatio || 1)
    const height = Math.max(1, Math.round(globalThis.innerHeight * pixelRatio))
    const width = Math.max(1, Math.round(globalThis.innerWidth * pixelRatio))
    const query = encodeURIComponent(BUCKET_QUERY[bucket])
    const url = `https://services.bonjourr.fr/backgrounds/unsplash/images/search?h=${height}&w=${width}&query=${query}`

    try {
        const response = await fetch(url)
        if (!response.ok) {
            return []
        }

        const json = await response.json() as Record<string, BackgroundImage[]>
        const list = json['unsplash-images-search'] ?? []
        const images = list.filter((image) => image?.format === 'image' && !!image.urls?.full)
        const ranked = images
            .map((image) => ({ image, score: bucketScore(bucket, image) }))
            .filter((item) => item.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, 6)
            .map((item) => item.image)
        return ranked.length > 0 ? ranked : images
    } catch {
        return []
    }
}

function bucketScore(bucket: WeatherBucket, image: BackgroundImage): number {
    const page = (image.page ?? '').toLowerCase()
    if (BUCKET_REJECT[bucket].some((hint) => page.includes(hint))) {
        return 0
    }

    let score = 0
    for (const hint of BUCKET_HINTS[bucket]) {
        if (page.includes(hint)) {
            score += 3
        }
    }

    if (score === 0) {
        return 0
    }

    const light = colorLightness(image.color)
    if (bucket === 'clear-day') {
        score += light
    }
    if (bucket === 'clear-night') {
        score += 1 - light
    }
    if (bucket === 'overcast' || bucket === 'rain') {
        score += 1 - Math.abs(light - 0.45)
    }

    return score
}

function colorLightness(color: string | undefined): number {
    const hex = (color ?? '').replace('#', '')
    if (hex.length !== 6) {
        return 0.5
    }

    const r = Number.parseInt(hex.slice(0, 2), 16)
    const g = Number.parseInt(hex.slice(2, 4), 16)
    const b = Number.parseInt(hex.slice(4, 6), 16)
    if (![r, g, b].every((value) => Number.isFinite(value))) {
        return 0.5
    }

    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

async function preloadImage(url: string): Promise<boolean> {
    const image = new Image()
    image.src = url

    try {
        await image.decode()
        return true
    } catch {
        return false
    }
}

function followsWeatherAtBoot(): boolean {
    try {
        const parsed = JSON.parse(localStorage.getItem('bonjourr-addon-soundscape') || '{}') as { rainMode?: string }
        return parsed.rainMode === 'weather'
    } catch {
        return false
    }
}

// Runs before Bonjourr applies its own wallpaper, so it never shows up for a few frames
function holdWeatherBoot(): void {
    if (!followsWeatherAtBoot()) {
        return
    }

    bootHold = true
    setBackgroundApplyHold(true)
    document.documentElement.classList.add(BOOT_CLASS)
    bootTimeout = globalThis.setTimeout(() => {
        void showUserWallpaper()
    }, BOOT_TIMEOUT_MS)
}

function releaseWeatherBoot(): void {
    if (!bootHold) {
        return
    }

    bootHold = false
    globalThis.clearTimeout(bootTimeout)
    document.documentElement.classList.remove(BOOT_CLASS)
    document.getElementById('background-wrapper')?.classList.remove('hidden')
    document.dispatchEvent(new Event('addon-weather-condition'))
}

function sameWallpaper(left: string, right: string): boolean {
    return left !== '' && wallpaperKey(left) === wallpaperKey(right)
}

function wallpaperKey(url: string): string {
    const match = url.match(/photo-[^/?]+/)
    return match?.[0] ?? url
}

function currentWallpaperUrl(): string {
    const media = document.getElementById('background-media')
    const visible = [...(media?.children ?? [])].find((child) => !child.classList.contains('hiding'))

    if (!(visible instanceof HTMLElement)) {
        return ''
    }

    const match = visible.style.backgroundImage.match(/url\((['"]?)(.*?)\1\)/)
    return match?.[2]?.trim() ?? ''
}

function dayIndex(day: string, bucket: WeatherBucket, length: number): number {
    let hash = 0
    const text = `${day}:${bucket}`
    for (let i = 0; i < text.length; i++) {
        hash = (hash * 31 + text.charCodeAt(i)) >>> 0
    }

    return hash % length
}

function readCache(): WeatherWallpaperCache {
    try {
        const parsed = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') as Partial<WeatherWallpaperCache>
        if (parsed.version === CACHE_VERSION) {
            return {
                version: CACHE_VERSION,
                buckets: parsed.buckets ?? {},
                picks: parsed.picks ?? {},
                pickDay: parsed.pickDay ?? '',
            }
        }
    } catch {
        // A broken cache is replaced by an empty one.
    }

    return { version: CACHE_VERSION, buckets: {}, picks: {}, pickDay: '' }
}

function writeCache(cache: WeatherWallpaperCache): void {
    try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(cache))
    } catch {
        // Storage can be unavailable in restricted contexts.
    }
}

function setStatus(text: string): void {
    if (text === statusText) {
        return
    }

    statusText = text
    document.dispatchEvent(new Event('addon-weather-status'))
}
