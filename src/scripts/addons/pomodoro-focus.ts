const IDLE_MS = 2500

const pomodoroContainer = document.getElementById('pomodoro_container')
const modeHost = document.getElementById('pmdr_modes')

let capsule: HTMLSpanElement | null = null
let idleTimer: ReturnType<typeof setTimeout> | undefined
let watching = false
let wasShown = false

queueMicrotask(() => {
    mountCapsule()
    bindModeCapsule()
    watchPomodoroChrome()
    syncPomodoroChrome()
})

function mountCapsule(): void {
    if (!modeHost || modeHost.querySelector('.addon-pmdr-capsule')) {
        capsule = modeHost?.querySelector('.addon-pmdr-capsule') ?? null
        return
    }

    capsule = document.createElement('span')
    capsule.className = 'addon-pmdr-capsule'
    capsule.setAttribute('aria-hidden', 'true')
    modeHost.prepend(capsule)
}

function bindModeCapsule(): void {
    modeHost?.addEventListener('pointerdown', (event) => {
        const mode = (event.target as HTMLElement | null)?.closest('.pomodoro_mode')

        if (mode instanceof HTMLElement) {
            moveCapsule(mode, true)
        }
    })

    modeHost?.addEventListener('change', () => {
        moveCapsule(selectedMode(), true)
    })

    globalThis.addEventListener('resize', () => {
        moveCapsule(selectedMode(), false)
    })

    document.fonts.addEventListener('loadingdone', () => {
        moveCapsule(selectedMode(), false)
    })
}

function watchPomodoroChrome(): void {
    const observer = new MutationObserver(() => {
        syncPomodoroChrome()
    })

    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] })

    if (pomodoroContainer) {
        observer.observe(pomodoroContainer, { attributes: true, attributeFilter: ['class'] })
    }
}

function syncPomodoroChrome(): void {
    const open = document.body.classList.contains('addon-pomodoro-open')
    const shown = document.body.classList.contains('addon-pomodoro-shown')

    if (!shown) {
        wasShown = false
        stopIdleWatch()
        setIdle(false)
        return
    }

    // Slides between modes, but starts in place when the screen opens
    const animate = wasShown
    wasShown = true
    requestAnimationFrame(() => {
        moveCapsule(selectedMode(), animate)
    })

    if (open && isTimerRunning()) {
        startIdleWatch()
        return
    }

    stopIdleWatch()

    if (open) {
        setIdle(false)
    }
}

function startIdleWatch(): void {
    if (!watching) {
        watching = true
        document.addEventListener('pointermove', onFocusPointerMove)
    }

    scheduleIdle()
}

function stopIdleWatch(): void {
    if (watching) {
        watching = false
        document.removeEventListener('pointermove', onFocusPointerMove)
    }

    globalThis.clearTimeout(idleTimer)
}

function onFocusPointerMove(): void {
    setIdle(false)
    scheduleIdle()
}

function scheduleIdle(): void {
    globalThis.clearTimeout(idleTimer)

    if (!document.body.classList.contains('addon-pomodoro-open') || !isTimerRunning()) {
        return
    }

    idleTimer = globalThis.setTimeout(() => {
        if (document.body.classList.contains('addon-pomodoro-open') && isTimerRunning()) {
            setIdle(true)
        }
    }, IDLE_MS)
}

function setIdle(idle: boolean): void {
    document.body.classList.toggle('addon-pomodoro-idle', idle)
}

function isTimerRunning(): boolean {
    return !!pomodoroContainer?.classList.contains('started')
}

function selectedMode(): HTMLElement | null {
    return modeHost?.querySelector<HTMLElement>('.pomodoro_mode:has(input:checked)') ?? null
}

function moveCapsule(mode: HTMLElement | null, animate: boolean): void {
    if (!(modeHost && capsule && mode)) {
        capsule?.classList.remove('is-ready')
        return
    }

    // Offsets ignore the scale of the opening transition
    capsule.classList.toggle('is-animated', animate)
    capsule.style.width = `${mode.offsetWidth}px`
    capsule.style.height = `${mode.offsetHeight}px`
    capsule.style.transform = `translate(${mode.offsetLeft}px, ${mode.offsetTop}px)`
    capsule.classList.add('is-ready')
}
