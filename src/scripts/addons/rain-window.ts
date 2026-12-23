// @ts-types="./vendor/raindrop-fx/index.d.ts"
import type RaindropFX from './vendor/raindrop-fx/index.js'
// @ts-types="./vendor/raindrop-fx/index.d.ts"
import type { RaindropFxOptions } from './vendor/raindrop-fx/index.js'
import { mountRainCanvas, setRainActive } from './rain-canvas.ts'
import { currentWeatherCondition, RAIN_CONDITIONS, weatherWallpaperBooting } from './weather-wallpaper.ts'

export type RainMode = 'off' | 'window' | 'weather'
export type RainDensity = 'light' | 'heavy'

interface WallpaperSource {
    url: string
    layer: HTMLElement
}

interface WindowSize {
    width: number
    height: number
    scale: number
}

interface RainPreset {
    spawnInterval: [number, number]
    spawnSize: [number, number]
    spawnLimit: number
    dropletsPerSeconds: number
    fallbackIntensity: number
}

const LIGHT_PRESET: RainPreset = {
    spawnInterval: [0.42, 0.78],
    spawnSize: [26, 48],
    spawnLimit: 260,
    dropletsPerSeconds: 36,
    fallbackIntensity: 0.38,
}

const HEAVY_PRESET: RainPreset = {
    spawnInterval: [0.08, 0.16],
    spawnSize: [40, 82],
    spawnLimit: 860,
    dropletsPerSeconds: 160,
    fallbackIntensity: 0.86,
}

const HEAVY_CONDITIONS = new Set(['rain', 'thunderstorm'])
const WINDOW_FADE_MS = 220
const WALLPAPER_FADE_MS = 1250

// Sharp on scaled displays, but never more pixels than a 1440p screen
const MAX_SCALE = 1.5
const MAX_PIXELS = 2560 * 1440

// Fixed simulation steps, so the rain falls at the same speed on every refresh rate
const STEP_SEC = 0.03
const STEPS_PER_MS = 165 / 1000
const MAX_STEPS_PER_FRAME = 6
const MIN_FRAME_MS = 10

type RaindropCtor = new (options: RaindropFxOptions) => RaindropFX

let mounted = false
let canvasEl: HTMLCanvasElement | null = null
let fx: RaindropFX | null = null
let fxReady: Promise<void> | undefined
let RaindropFXClass: RaindropCtor | undefined
let raindropLoad: Promise<RaindropCtor | undefined> | undefined
let windowBroken = false
let mode: RainMode = 'off'
let density: RainDensity = 'light'
let statusText = ''
let reducedMotion = false
let applySeq = 0
let refreshTimer: ReturnType<typeof setTimeout> | undefined
let hideTimer: ReturnType<typeof setTimeout> | undefined
let seenWallpaper = ''
let wallpaperFadePending = false
let wallpaperImage: { url: string; load: Promise<HTMLImageElement> } | undefined
let paintedBackground = ''
let rafId = 0
let lastFrame = 0
let pendingSteps = 0

export function mountRainScene(): void {
    if (mounted) {
        return
    }

    mounted = true
    mountRainCanvas()
    reducedMotion = globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches
    bindRainScene()
}

export function setRainScene(nextMode: RainMode, nextDensity: RainDensity): void {
    mode = nextMode
    density = nextDensity
    void syncRainScene()
}

export function getRainStatus(): string {
    return statusText
}

export function weatherRainDensity(): RainDensity {
    return HEAVY_CONDITIONS.has(currentWeatherCondition()) ? 'heavy' : 'light'
}

function bindRainScene(): void {
    const motion = globalThis.matchMedia('(prefers-reduced-motion: reduce)')
    motion.addEventListener('change', (event) => {
        reducedMotion = event.matches
        void syncRainScene()
    })

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            applySeq++
            stopLoop()
            return
        }

        void syncRainScene()
    })

    globalThis.addEventListener('resize', () => {
        scheduleRefresh()
    }, { passive: true })

    const media = document.getElementById('background-media')
    const wrapper = document.getElementById('background-wrapper')

    seenWallpaper = currentWallpaperKey()

    if (media) {
        const mediaObserver = new MutationObserver(() => {
            onWallpaperMutation()
        })
        mediaObserver.observe(media, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class', 'style'],
        })
    }

    if (wrapper) {
        const wrapperObserver = new MutationObserver(() => {
            scheduleRefresh()
        })
        wrapperObserver.observe(wrapper, {
            attributes: true,
            attributeFilter: ['data-type', 'class'],
        })
    }

    // Blur and brightness are custom properties on <html>
    const styleObserver = new MutationObserver(() => {
        scheduleRefresh()
    })
    styleObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['style'],
    })
}

function scheduleRefresh(): void {
    if (wallpaperFadePending || !shouldShowRain()) {
        return
    }

    globalThis.clearTimeout(refreshTimer)
    refreshTimer = globalThis.setTimeout(() => {
        void syncRainScene()
    }, 140)
}

function onWallpaperMutation(): void {
    const key = currentWallpaperKey()
    const changed = key.length > 0 && seenWallpaper.length > 0 && key !== seenWallpaper
    if (key) {
        seenWallpaper = key
    }

    if (changed && (wallpaperFadePending || windowIsCovering())) {
        revealNativeForWallpaperFade()
        return
    }

    scheduleRefresh()
}

function windowIsCovering(): boolean {
    return document.body.classList.contains('addon-rain-window') &&
        !!canvasEl?.classList.contains('is-visible')
}

function revealNativeForWallpaperFade(): void {
    wallpaperFadePending = true
    applySeq++
    uncoverWallpaper()
    globalThis.clearTimeout(refreshTimer)
    refreshTimer = globalThis.setTimeout(() => {
        wallpaperFadePending = false
        void syncRainScene()
    }, WALLPAPER_FADE_MS)
}

function currentWallpaperKey(): string {
    const source = readWallpaperSource()
    if (!source) {
        return ''
    }

    const match = source.url.match(/photo-[^/?]+/)
    return match?.[0] ?? source.url
}

async function syncRainScene(): Promise<void> {
    if (weatherWallpaperBooting()) {
        return
    }

    const seq = ++applySeq
    const wantsRain = shouldShowRain()

    if (!wantsRain || reducedMotion) {
        stopWindow()
        setRainActive(false)
        publishStatus(reducedMotion && wantsRain ? '已按减少动态关闭雨效' : '')
        return
    }

    if (document.hidden) {
        stopLoop()
        return
    }

    const preset = density === 'heavy' ? HEAVY_PRESET : LIGHT_PRESET

    // The photo is often still loading on a new tab. Wait for it instead of flashing the 2D rain.
    if (!windowBroken && wallpaperPending()) {
        return
    }

    const windowReady = await tryStartWindow(preset, seq)
    if (seq !== applySeq) {
        return
    }

    if (windowReady) {
        setRainActive(false)
        publishStatus(mode === 'weather' ? '雨窗' : '')
        return
    }

    stopWindow()
    setRainActive(true, preset.fallbackIntensity)
    publishStatus('当前壁纸无法折射，已用细雨')
}

function shouldShowRain(): boolean {
    if (mode === 'weather') {
        return RAIN_CONDITIONS.has(currentWeatherCondition())
    }

    return mode === 'window'
}

// Every await is followed by a sequence check: a newer call owns the scene from then on
async function tryStartWindow(preset: RainPreset, seq: number): Promise<boolean> {
    const source = readWallpaperSource()
    if (windowBroken || !source) {
        return false
    }

    try {
        const image = await loadWallpaperImage(source.url)
        if (seq !== applySeq) {
            return false
        }

        const size = windowSize()
        const signature = backgroundSignature(source, size)
        const RaindropFX = await loadRaindropClass()
        if (seq !== applySeq || !RaindropFX) {
            return false
        }

        if (!fx) {
            createWindow(RaindropFX, paintWallpaper(source, image, size), size)
            paintedBackground = signature
        }

        await fxReady
        if (seq !== applySeq || !fx) {
            return false
        }

        applyPreset(fx, preset, size.scale)

        if (signature !== paintedBackground) {
            updateWindow(fx, paintWallpaper(source, image, size), size)
            paintedBackground = signature
        }

        globalThis.clearTimeout(hideTimer)
        startLoop()

        if (windowIsCovering()) {
            return true
        }

        await waitFrames(4)
        if (seq !== applySeq) {
            return false
        }

        canvasEl?.classList.add('is-visible')
        await waitMs(WINDOW_FADE_MS + 40)
        if (seq !== applySeq || !canvasEl) {
            return false
        }

        document.body.classList.add('addon-rain-window')
        return true
    } catch {
        return false
    }
}

function createWindow(RaindropFX: RaindropCtor, background: HTMLCanvasElement, size: WindowSize): void {
    const host = document.getElementById('background-wrapper') ?? document.body
    const canvas = document.createElement('canvas')
    canvas.id = 'addon-rain-window'
    canvas.setAttribute('aria-hidden', 'true')
    canvas.width = size.width
    canvas.height = size.height
    canvas.addEventListener('webglcontextlost', dropWindow)
    host.appendChild(canvas)
    canvasEl = canvas

    try {
        fx = new RaindropFX({
            canvas,
            width: size.width,
            height: size.height,
            background,
            mist: false,
            backgroundBlurSteps: 1,
        })
    } catch (error) {
        dropWindow()
        throw error
    }

    fxReady = fx.renderer.loadAssets().catch(dropWindow)
}

// The library stays out of the startup bundle until a rain window actually needs it
function loadRaindropClass(): Promise<RaindropCtor | undefined> {
    if (RaindropFXClass) {
        return Promise.resolve(RaindropFXClass)
    }

    if (raindropLoad) {
        return raindropLoad
    }

    raindropLoad = new Promise((resolve) => {
        const existing = readRaindropClass()
        if (existing) {
            RaindropFXClass = existing
            resolve(existing)
            return
        }

        const script = document.createElement('script')
        script.src = raindropScriptUrl()
        script.async = true
        script.onload = () => {
            const loaded = readRaindropClass()
            RaindropFXClass = loaded
            if (!loaded) {
                raindropLoad = undefined
            }
            resolve(loaded)
        }
        script.onerror = () => {
            raindropLoad = undefined
            resolve(undefined)
        }
        document.head.appendChild(script)
    })

    return raindropLoad
}

function readRaindropClass(): RaindropCtor | undefined {
    const loaded = (globalThis as typeof globalThis & { RaindropFX?: RaindropCtor }).RaindropFX
    return typeof loaded === 'function' ? loaded : undefined
}

function raindropScriptUrl(): string {
    const runtime = globalThis.chrome?.runtime
    if (runtime?.id && runtime.getURL) {
        return runtime.getURL('src/scripts/raindrop-fx.js')
    }

    return 'src/scripts/raindrop-fx.js'
}

// Without a usable GL context the page falls back to 2D rain until the next tab
function dropWindow(): void {
    windowBroken = true
    stopLoop()
    document.body.classList.remove('addon-rain-window')
    canvasEl?.remove()
    canvasEl = null
    fx = null
    void syncRainScene()
}

// Resizing clears the canvas, so a frame is drawn in the same task to avoid a black flash
function updateWindow(rain: RaindropFX, background: HTMLCanvasElement, size: WindowSize): void {
    if (canvasEl?.width !== size.width || canvasEl.height !== size.height) {
        rain.resize(size.width, size.height)
    }

    void rain.setBackground(background)
    rain.renderer.render(rain.simulator.raindrops, { dt: 0, total: performance.now() / 1000 })
}

function applyPreset(rain: RaindropFX, preset: RainPreset, scale: number): void {
    rain.options.spawnInterval = preset.spawnInterval
    rain.options.spawnLimit = preset.spawnLimit
    rain.options.dropletsPerSeconds = preset.dropletsPerSeconds
    rain.options.spawnSize = [preset.spawnSize[0] * scale, preset.spawnSize[1] * scale]
    rain.options.dropletSize = [10 * scale, 30 * scale]
    rain.options.trailDistance = [20 * scale, 30 * scale]
    rain.options.gravity = 2400 * scale
    rain.options.evaporate = 10 * scale * scale
}

function windowSize(): WindowSize {
    const viewWidth = Math.max(1, globalThis.innerWidth)
    const viewHeight = Math.max(1, globalThis.innerHeight)
    const budget = Math.sqrt(MAX_PIXELS / (viewWidth * viewHeight))
    const scale = Math.max(1, Math.min(globalThis.devicePixelRatio || 1, MAX_SCALE, budget))

    return {
        width: Math.round(viewWidth * scale),
        height: Math.round(viewHeight * scale),
        scale,
    }
}

function startLoop(): void {
    if (rafId || document.hidden) {
        return
    }

    lastFrame = 0
    pendingSteps = 0
    rafId = requestAnimationFrame(renderFrame)
}

function stopLoop(): void {
    cancelAnimationFrame(rafId)
    rafId = 0
}

function renderFrame(now: number): void {
    if (!fx) {
        rafId = 0
        return
    }

    rafId = requestAnimationFrame(renderFrame)

    if (lastFrame === 0) {
        lastFrame = now
        return
    }

    const elapsed = now - lastFrame
    if (elapsed < MIN_FRAME_MS) {
        return
    }

    lastFrame = now
    pendingSteps = Math.min(MAX_STEPS_PER_FRAME, pendingSteps + elapsed * STEPS_PER_MS)

    const steps = Math.floor(pendingSteps)
    const total = now / 1000
    pendingSteps -= steps

    for (let i = 0; i < steps; i++) {
        fx.simulator.update({ dt: STEP_SEC, total })
    }

    fx.renderer.render(fx.simulator.raindrops, { dt: STEP_SEC * steps, total })
}

function uncoverWallpaper(): void {
    document.body.classList.remove('addon-rain-window')
    canvasEl?.classList.remove('is-visible')
}

function stopWindow(): void {
    uncoverWallpaper()
    globalThis.clearTimeout(hideTimer)

    if (document.hidden || reducedMotion) {
        stopLoop()
        return
    }

    hideTimer = globalThis.setTimeout(stopLoop, WINDOW_FADE_MS)
}

function waitMs(ms: number): Promise<void> {
    return new Promise((resolve) => {
        globalThis.setTimeout(resolve, ms)
    })
}

function waitFrames(count: number): Promise<void> {
    return new Promise((resolve) => {
        const step = (left: number): void => {
            if (left <= 0) {
                resolve()
                return
            }

            globalThis.requestAnimationFrame(() => {
                step(left - 1)
            })
        }

        step(count)
    })
}

function wallpaperPending(): boolean {
    const type = document.getElementById('background-wrapper')?.dataset.type
    if (type === 'color' || type === 'videos') {
        return false
    }

    return !readWallpaperSource()
}

function readWallpaperSource(): WallpaperSource | null {
    const wrapper = document.getElementById('background-wrapper')
    if (!wrapper || wrapper.dataset.type === 'color') {
        return null
    }

    const media = document.getElementById('background-media')
    if (!media) {
        return null
    }

    const visible = [...media.children].find((child) => {
        return child instanceof HTMLElement && !child.classList.contains('hiding')
    })

    if (!(visible instanceof HTMLElement) || !visible.classList.contains('background-image')) {
        return null
    }

    const match = visible.style.backgroundImage.match(/url\((['"]?)(.*?)\1\)/)
    const url = match?.[2]?.trim()
    return url ? { url, layer: visible } : null
}

function backgroundSignature(source: WallpaperSource, size: WindowSize): string {
    const style = getComputedStyle(source.layer)
    return [
        source.url,
        size.width,
        size.height,
        style.backgroundPosition,
        readCssNumber('--brightness', 0.8),
        readCssNumber('--blur', 15),
    ].join('|')
}

function paintWallpaper(source: WallpaperSource, image: HTMLImageElement, size: WindowSize): HTMLCanvasElement {
    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height

    const ctx = canvas.getContext('2d')
    if (!ctx) {
        throw new Error('wallpaper canvas unavailable')
    }

    const brightness = readCssNumber('--brightness', 0.8)
    const blurPx = Math.max(0, readCssNumber('--blur', 15)) * size.scale
    const style = getComputedStyle(source.layer)
    const cover = Math.max(size.width / image.naturalWidth, size.height / image.naturalHeight) * 1.1
    const drawWidth = image.naturalWidth * cover
    const drawHeight = image.naturalHeight * cover
    const x = positionOffset(style.backgroundPositionX, size.width, drawWidth, size.scale)
    const y = positionOffset(style.backgroundPositionY, size.height, drawHeight, size.scale)

    ctx.filter = blurPx > 0 ? `blur(${blurPx}px) brightness(${brightness})` : `brightness(${brightness})`
    ctx.drawImage(image, x, y, drawWidth, drawHeight)
    return canvas
}

function positionOffset(value: string, view: number, draw: number, scale: number): number {
    if (value.endsWith('%')) {
        return (view - draw) * (Number.parseFloat(value) / 100)
    }

    if (value.endsWith('px')) {
        return Number.parseFloat(value) * scale
    }

    return (view - draw) / 2
}

// Keeps the last wallpaper, so refreshes and resizes do not download it again
function loadWallpaperImage(url: string): Promise<HTMLImageElement> {
    if (wallpaperImage?.url === url) {
        return wallpaperImage.load
    }

    const load = decodeWallpaper(url)
    wallpaperImage = { url, load }
    load.catch(() => {
        if (wallpaperImage?.load === load) {
            wallpaperImage = undefined
        }
    })

    return load
}

async function decodeWallpaper(url: string): Promise<HTMLImageElement> {
    const remote = /^https?:/i.test(url) && !url.startsWith(location.origin)
    const image = new Image()

    if (remote) {
        const objectUrl = URL.createObjectURL(await fetchWallpaper(url))
        try {
            image.src = objectUrl
            await image.decode()
        } finally {
            URL.revokeObjectURL(objectUrl)
        }
    } else {
        image.src = url
        await image.decode()
    }

    return image
}

// The cached copy may come from a CSS request without CORS headers, so retry past the cache
async function fetchWallpaper(url: string): Promise<Blob> {
    try {
        return await requestWallpaper(url, 'default')
    } catch {
        return await requestWallpaper(url, 'no-cache')
    }
}

async function requestWallpaper(url: string, cache: RequestCache): Promise<Blob> {
    const response = await fetch(url, { mode: 'cors', credentials: 'omit', cache })
    if (!response.ok) {
        throw new Error('wallpaper fetch failed')
    }

    return await response.blob()
}

function readCssNumber(name: string, fallback: number): number {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    const value = Number.parseFloat(raw)
    return Number.isFinite(value) ? value : fallback
}

function publishStatus(text: string): void {
    statusText = text
    document.dispatchEvent(new Event('addon-rain-status'))
}
