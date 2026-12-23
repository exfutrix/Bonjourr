interface RainDrop {
    x: number
    y: number
    len: number
    speed: number
    alpha: number
    width: number
    windSin: number
    windCos: number
    near: boolean
}

const MIN_DROPS = 56
const MAX_DROPS = 84
const MAX_DPR = 1.75
const FADE_MS = 240

let canvasEl: HTMLCanvasElement | null = null
let reducedMotion = false
let isLightBackdrop = false
let width = 0
let height = 0
let dpr = 1
let rafId = 0
let lastTs = 0
const drops: RainDrop[] = []
let running = false
let active = false
let intensity = 0.55
let fadeTimer: ReturnType<typeof setTimeout> | undefined
let resizeTimer: ReturnType<typeof setTimeout> | undefined

export function mountRainCanvas(): void {
    if (canvasEl) {
        return
    }

    const host = document.getElementById('background-wrapper') ?? document.body
    canvasEl = document.createElement('canvas')
    canvasEl.id = 'addon-rain-canvas'
    canvasEl.setAttribute('aria-hidden', 'true')
    host.appendChild(canvasEl)

    reducedMotion = globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches
    isLightBackdrop = detectLightBackdrop()
    bindRainCanvas()
}

export function setRainActive(nextActive: boolean, nextIntensity = intensity): void {
    active = nextActive
    intensity = clampIntensity(nextIntensity)
    canvasEl?.classList.toggle('is-visible', active && !reducedMotion)
    syncRainLoop()
}

function bindRainCanvas(): void {
    const motion = globalThis.matchMedia('(prefers-reduced-motion: reduce)')
    motion.addEventListener('change', (event) => {
        reducedMotion = event.matches
        canvasEl?.classList.toggle('is-visible', active && !reducedMotion)
        syncRainLoop()
    })

    globalThis.addEventListener('resize', () => {
        globalThis.clearTimeout(resizeTimer)
        resizeTimer = globalThis.setTimeout(() => {
            if (running) {
                resizeCanvas()
            }
        }, 120)
    }, { passive: true })

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            stopLoop()
            return
        }

        syncRainLoop()
    })

    const observer = new MutationObserver(() => {
        isLightBackdrop = detectLightBackdrop()
    })

    observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
    })
}

function syncRainLoop(): void {
    globalThis.clearTimeout(fadeTimer)

    if (active && !reducedMotion) {
        startLoop()
        return
    }

    // Keeps raining while the canvas fades out
    if (running && !reducedMotion) {
        fadeTimer = globalThis.setTimeout(releaseCanvas, FADE_MS)
        return
    }

    releaseCanvas()
}

function detectLightBackdrop(): boolean {
    return document.documentElement.getAttribute('data-theme') === 'light'
}

function clampIntensity(val: number): number {
    if (!Number.isFinite(val)) {
        return 0.55
    }

    return Math.max(0.25, Math.min(1, val))
}

function targetDropCount(val: number): number {
    const t = (clampIntensity(val) - 0.25) / 0.75
    return Math.round(MIN_DROPS + t * (MAX_DROPS - MIN_DROPS))
}

function createDrop(randomY = true): RainDrop {
    const near = Math.random() > 0.64
    const speed = near ? 340 + Math.random() * 110 : 190 + Math.random() * 80
    const len = speed * (near ? 0.062 : 0.052) + Math.random() * 3
    const alpha = near ? 0.34 + Math.random() * 0.12 : 0.18 + Math.random() * 0.08
    const widthPx = near ? 0.82 + Math.random() * 0.18 : 0.48 + Math.random() * 0.16
    const angle = 0.11 + Math.random() * 0.07

    return {
        x: Math.random() * (width + 160) - 80,
        y: randomY ? Math.random() * (height + len) - len : -len - Math.random() * 80,
        len,
        speed,
        alpha,
        width: widthPx,
        windSin: Math.sin(angle),
        windCos: Math.cos(angle),
        near,
    }
}

function syncDropPool(count: number): void {
    while (drops.length < count) {
        drops.push(createDrop(true))
    }

    if (drops.length > count) {
        drops.length = count
    }
}

function resizeCanvas(): void {
    if (!canvasEl) {
        return
    }

    dpr = Math.min(globalThis.devicePixelRatio || 1, MAX_DPR)
    width = Math.max(1, globalThis.innerWidth)
    height = Math.max(1, globalThis.innerHeight)

    const pixelWidth = Math.round(width * dpr)
    const pixelHeight = Math.round(height * dpr)

    if (canvasEl.width !== pixelWidth || canvasEl.height !== pixelHeight) {
        canvasEl.width = pixelWidth
        canvasEl.height = pixelHeight
    }
}

// Shrinks the bitmap so a hidden canvas does not hold a fullscreen buffer
function releaseCanvas(): void {
    stopLoop()

    if (canvasEl && canvasEl.width > 1) {
        canvasEl.width = 1
        canvasEl.height = 1
    }
}

function stopLoop(): void {
    running = false

    if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
    }

    lastTs = 0
}

function renderFrame(ts: number): void {
    if (!running || !canvasEl) {
        return
    }

    const ctx = canvasEl.getContext('2d')
    if (!ctx) {
        stopLoop()
        return
    }

    if (lastTs === 0) {
        lastTs = ts
    }

    const dt = Math.min(0.05, Math.max(0, (ts - lastTs) / 1000))
    lastTs = ts

    const eff = clampIntensity(intensity)
    syncDropPool(targetDropCount(eff))

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)
    ctx.lineCap = 'round'

    const speedScale = 0.78 + eff * 0.36
    const alphaScale = 0.92 + eff * 0.22
    const baseRgb = isLightBackdrop ? '62, 86, 114' : '214, 228, 242'
    const shadeRgb = isLightBackdrop ? '255, 255, 255' : '10, 16, 26'

    ctx.globalCompositeOperation = 'source-over'

    for (let i = 0; i < drops.length; i++) {
        const drop = drops[i]
        const move = drop.speed * speedScale * dt
        drop.x -= move * drop.windSin
        drop.y += move * drop.windCos

        if (drop.y - drop.len > height + 16 || drop.x < -100) {
            drops[i] = createDrop(false)
            drops[i].x = Math.random() * (width + 200) - 40
            continue
        }

        const xTail = drop.x + drop.len * drop.windSin
        const yTail = drop.y - drop.len * drop.windCos
        const alpha = Math.min(0.5, drop.alpha * alphaScale)
        const shade = Math.min(0.16, alpha * 0.38)
        const grad = ctx.createLinearGradient(xTail, yTail, drop.x, drop.y)
        grad.addColorStop(0, `rgba(${baseRgb}, 0)`)
        grad.addColorStop(0.55, `rgba(${baseRgb}, ${(alpha * 0.45).toFixed(3)})`)
        grad.addColorStop(1, `rgba(${baseRgb}, ${alpha.toFixed(3)})`)

        ctx.strokeStyle = `rgba(${shadeRgb}, ${shade.toFixed(3)})`
        ctx.lineWidth = drop.width + 0.35
        ctx.beginPath()
        ctx.moveTo(xTail, yTail)
        ctx.lineTo(drop.x, drop.y)
        ctx.stroke()

        ctx.strokeStyle = grad
        ctx.lineWidth = drop.width
        ctx.beginPath()
        ctx.moveTo(xTail, yTail)
        ctx.lineTo(drop.x, drop.y)
        ctx.stroke()
    }

    rafId = requestAnimationFrame(renderFrame)
}

function startLoop(): void {
    if (running || reducedMotion || !active || document.hidden || !canvasEl) {
        return
    }

    resizeCanvas()
    running = true
    lastTs = 0
    rafId = requestAnimationFrame(renderFrame)
}
