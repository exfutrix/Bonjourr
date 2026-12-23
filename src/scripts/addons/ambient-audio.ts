export type SoundId =
    | 'river'
    | 'waves'
    | 'campfire'
    | 'droplets'
    | 'jungle'
    | 'light-rain'
    | 'rain-on-leaves'

interface TrackNode {
    source: AudioBufferSourceNode
    gain: GainNode
}

interface PendingStop {
    timer?: ReturnType<typeof setTimeout>
    node: TrackNode
}

const FADE_SEC = 0.3
const START_DELAY_SEC = 0.03
const LOOP_CROSSFADE_SEC = 0.1

let ctx: AudioContext | null = null
let masterGain: GainNode | null = null
let compressor: DynamicsCompressorNode | null = null
let suspendTimer: ReturnType<typeof setTimeout> | null = null
let playbackEpoch = 0

const bufferCache = new Map<SoundId, AudioBuffer>()
const inflightLoads = new Map<SoundId, Promise<AudioBuffer | null>>()
const activeTracks = new Map<SoundId, TrackNode>()
const pendingStops = new Set<PendingStop>()
const desiredVolumes = new Map<SoundId, number>()

export function resolveSoundUrl(id: SoundId): string {
    const path = `src/assets/sounds/${id}.ogg`

    if (typeof chrome !== 'undefined' && chrome.runtime?.id && typeof chrome.runtime.getURL === 'function') {
        return chrome.runtime.getURL(path)
    }

    return new URL(path, document.baseURI).href
}

export async function setTrackVolume(id: SoundId, volume: number): Promise<boolean> {
    const clamped = clampVol(volume)
    desiredVolumes.set(id, clamped)

    if (clamped <= 0) {
        stopTrackNode(id)
        return true
    }

    const ac = ensureGraph()
    if (!ac || !masterGain) {
        return false
    }

    const myEpoch = playbackEpoch

    if (suspendTimer !== null) {
        globalThis.clearTimeout(suspendTimer)
        suspendTimer = null
    }

    try {
        if (ac.state !== 'running') {
            if (activeTracks.size === 0) {
                silenceGain(masterGain, ac.currentTime)
            }
            await ac.resume()
        }
    } catch {
        return false
    }

    if (
        myEpoch !== playbackEpoch ||
        ac !== ctx ||
        !masterGain ||
        (desiredVolumes.get(id) ?? 0) <= 0
    ) {
        return false
    }

    const targetGain = toPerceptualGain(desiredVolumes.get(id) ?? clamped)
    const now = ac.currentTime
    const existing = activeTracks.get(id)

    if (existing) {
        rampMaster(now, 1)
        rampGain(existing.gain, now, targetGain)
        return true
    }

    const buffer = await loadTrackBuffer(ac, id)

    if (
        !buffer ||
        myEpoch !== playbackEpoch ||
        ac !== ctx ||
        !masterGain ||
        (desiredVolumes.get(id) ?? 0) <= 0
    ) {
        return false
    }

    // Another track may have stopped and suspended the context while this one was loading
    if (suspendTimer !== null) {
        globalThis.clearTimeout(suspendTimer)
        suspendTimer = null
    }
    if (ctx.state !== 'running') {
        void ctx.resume().catch(() => {})
    }

    const finalGain = toPerceptualGain(desiredVolumes.get(id) ?? clamped)
    const raceExisting = activeTracks.get(id)

    if (raceExisting) {
        rampGain(raceExisting.gain, ctx.currentTime, finalGain)
        return true
    }

    const startAt = ctx.currentTime + START_DELAY_SEC
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.loop = true
    source.loopEnd = (buffer.length - seamSamples(buffer)) / buffer.sampleRate

    const gain = ctx.createGain()
    gain.gain.value = 0
    silenceGain(gain, ctx.currentTime)
    gain.gain.setValueAtTime(0, startAt)
    gain.gain.linearRampToValueAtTime(finalGain, startAt + FADE_SEC)

    source.connect(gain)
    gain.connect(masterGain)
    source.start(startAt)
    activeTracks.set(id, { source, gain })
    rampMaster(ctx.currentTime, 1)
    return true
}

export async function syncActiveTracks(tracks: Record<SoundId, number>): Promise<boolean> {
    const activeEntries: Array<[SoundId, number]> = []

    for (const [id, vol] of Object.entries(tracks) as Array<[SoundId, number]>) {
        const clamped = clampVol(vol)
        if (clamped > 0) {
            activeEntries.push([id, clamped])
        } else {
            desiredVolumes.set(id, 0)
            stopTrackNode(id)
        }
    }

    if (activeEntries.length === 0) {
        return false
    }

    const results = await Promise.all(activeEntries.map(([id, vol]) => setTrackVolume(id, vol)))
    return results.some(Boolean)
}

export function pauseAll(): void {
    playbackEpoch++
    desiredVolumes.clear()

    const ac = ctx
    const mg = masterGain
    const ids = Array.from(activeTracks.keys())

    if (!ac || !mg) {
        activeTracks.clear()
        return
    }

    const now = ac.currentTime

    try {
        mg.gain.cancelScheduledValues(now)
        mg.gain.setValueAtTime(Math.max(0.0001, mg.gain.value), now)
        mg.gain.linearRampToValueAtTime(0, now + FADE_SEC)
    } catch {
        // Context may already be closed.
    }

    for (const id of ids) {
        stopTrackNode(id)
    }

    scheduleSuspendIfIdle()
}

export function isAudioPlaying(): boolean {
    return activeTracks.size > 0
}

export function disposeAll(): void {
    playbackEpoch++
    desiredVolumes.clear()
    inflightLoads.clear()

    if (suspendTimer !== null) {
        globalThis.clearTimeout(suspendTimer)
        suspendTimer = null
    }

    for (const pending of pendingStops) {
        globalThis.clearTimeout(pending.timer)
        disposeTrackNode(pending.node)
    }

    pendingStops.clear()

    for (const node of activeTracks.values()) {
        disposeTrackNode(node)
    }

    activeTracks.clear()

    if (ctx) {
        const closing = ctx
        ctx = null
        masterGain = null
        compressor = null
        void closing.close().catch(() => {})
    }
}

function getAudioContextCtor(): typeof AudioContext | null {
    const w = globalThis as unknown as {
        AudioContext?: typeof AudioContext
        webkitAudioContext?: typeof AudioContext
    }

    return w.AudioContext || w.webkitAudioContext || null
}

function ensureGraph(): AudioContext | null {
    if (ctx && masterGain) {
        return ctx
    }

    const Ctor = getAudioContextCtor()
    if (!Ctor) {
        return null
    }

    try {
        ctx = new Ctor()
        masterGain = ctx.createGain()
        silenceGain(masterGain, ctx.currentTime)
        compressor = ctx.createDynamicsCompressor()
        compressor.threshold.value = -10
        compressor.knee.value = 12
        compressor.ratio.value = 6
        compressor.attack.value = 0.005
        compressor.release.value = 0.15
        masterGain.connect(compressor)
        compressor.connect(ctx.destination)
        return ctx
    } catch {
        ctx = null
        masterGain = null
        compressor = null
        return null
    }
}

function clampVol(volume: number): number {
    return Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0
}

function toPerceptualGain(volume: number): number {
    const v = clampVol(volume)
    return v <= 0 ? 0 : Math.pow(v, 2.2)
}

function seamSamples(buffer: AudioBuffer): number {
    return Math.min(
        Math.floor(buffer.sampleRate * LOOP_CROSSFADE_SEC),
        Math.floor(buffer.length / 8),
    )
}

// Blends the tail into the start. Playback loops before the tail, so the seam is continuous
function applySeamCrossfade(buffer: AudioBuffer): void {
    const fadeSamples = seamSamples(buffer)

    if (fadeSamples <= 1) {
        return
    }

    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
        const data = buffer.getChannelData(ch)
        const n = data.length

        for (let i = 0; i < fadeSamples; i++) {
            const t = i / fadeSamples
            data[i] = data[i] * t + data[n - fadeSamples + i] * (1 - t)
        }
    }
}

function loadTrackBuffer(ac: AudioContext, id: SoundId): Promise<AudioBuffer | null> {
    const cached = bufferCache.get(id)
    if (cached) {
        return Promise.resolve(cached)
    }

    const pending = inflightLoads.get(id)
    if (pending) {
        return pending
    }

    const job = (async () => {
        try {
            const res = await fetch(resolveSoundUrl(id))
            if (!res.ok) {
                return null
            }

            const arr = await res.arrayBuffer()
            const decoded = await ac.decodeAudioData(arr)
            applySeamCrossfade(decoded)
            bufferCache.set(id, decoded)
            return decoded
        } catch {
            return null
        } finally {
            inflightLoads.delete(id)
        }
    })()

    inflightLoads.set(id, job)
    return job
}

function scheduleSuspendIfIdle(): void {
    if (suspendTimer !== null) {
        globalThis.clearTimeout(suspendTimer)
        suspendTimer = null
    }

    const waitMs = Math.round((FADE_SEC + 0.1) * 1000)
    suspendTimer = globalThis.setTimeout(() => {
        suspendTimer = null

        if (activeTracks.size === 0 && ctx && ctx.state === 'running') {
            void ctx.suspend().catch(() => {})
        }
    }, waitMs)
}

function disposeTrackNode(node: TrackNode): void {
    try {
        node.source.stop()
    } catch {
        // Already stopped.
    }

    try {
        node.source.disconnect()
        node.gain.disconnect()
    } catch {
        // Already disconnected.
    }
}

function stopTrackNode(id: SoundId): void {
    const node = activeTracks.get(id)
    if (!node || !ctx) {
        activeTracks.delete(id)
        return
    }

    activeTracks.delete(id)

    const now = ctx.currentTime

    try {
        node.gain.gain.cancelScheduledValues(now)
        node.gain.gain.setValueAtTime(Math.max(0.0001, node.gain.gain.value), now)
        node.gain.gain.linearRampToValueAtTime(0, now + FADE_SEC)
    } catch {
        // Context may already be closed.
    }

    // The old node always finishes its own fade, even if the track starts again meanwhile
    const pending: PendingStop = { node }
    pendingStops.add(pending)
    pending.timer = globalThis.setTimeout(() => {
        pendingStops.delete(pending)
        disposeTrackNode(node)

        // Decoded audio is large, so silent tracks do not keep it in memory
        if (!activeTracks.has(id) && (desiredVolumes.get(id) ?? 0) <= 0) {
            bufferCache.delete(id)
        }
    }, Math.round((FADE_SEC + 0.06) * 1000))

    if (activeTracks.size === 0) {
        scheduleSuspendIfIdle()
    }
}

function rampGain(gain: GainNode, now: number, target: number): void {
    gain.gain.cancelScheduledValues(now)
    gain.gain.setValueAtTime(Math.max(0, gain.gain.value), now)
    gain.gain.linearRampToValueAtTime(Math.max(0, target), now + FADE_SEC)
}

function rampMaster(now: number, target: number): void {
    if (!masterGain) {
        return
    }

    masterGain.gain.cancelScheduledValues(now)
    masterGain.gain.setValueAtTime(Math.max(0, masterGain.gain.value), now)
    masterGain.gain.linearRampToValueAtTime(Math.max(0, target), now + FADE_SEC)
}

function silenceGain(gain: GainNode, now: number): void {
    gain.gain.cancelScheduledValues(now)
    gain.gain.setValueAtTime(0, now)
    gain.gain.value = 0
}
