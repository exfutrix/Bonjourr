import { initblocks } from '../features/links/index.ts'
import { storage } from '../storage.ts'

import type { Sync } from '../../types/sync.ts'

const COLLAPSE_KEY = 'bonjourr-addon-groups-collapsed'
const domlinkblocks = document.getElementById('linkblocks') as HTMLDivElement | null
const domlinkmini = document.getElementById('link-mini') as HTMLDivElement | null

let measuring = false
let slotHeight = 0
let measureQueued = false
let ready = false
let mouseWheelOnGroups = true
let collapsed = readCollapsed()
let switchGen = 0
let capsule: HTMLSpanElement | null = null
let resizeTimer: ReturnType<typeof setTimeout> | undefined

queueMicrotask(() => {
    if (!(domlinkblocks && domlinkmini)) {
        return
    }

    if (collapsed) {
        domlinkblocks.classList.add('addon-groups-collapsed')
    }

    ensureCapsule(domlinkmini)
    bindGroupSwitch(domlinkmini)
    watchLinks(domlinkblocks)
    storage.sync.get().then((data) => {
        mouseWheelOnGroups = data.advanced.mouseWheelOnGroups
    })
    waitForLinks().then(() => {
        ready = true
        applyCollapsedState()
        refreshSlotHeight(true)
        moveCapsule(false)
    })
})

function bindGroupSwitch(mini: HTMLDivElement): void {
    mini.addEventListener('click', onGroupClick, true)
    mini.addEventListener('wheel', onGroupWheel, { capture: true, passive: false })
}

function watchLinks(blocks: HTMLDivElement): void {
    const observer = new MutationObserver(() => {
        if (!ready || measuring) {
            return
        }

        queueMeasure()
        moveCapsule(true)
    })

    observer.observe(blocks, { childList: true, subtree: true })
    observer.observe(domlinkmini as HTMLDivElement, { childList: true, subtree: true })

    globalThis.addEventListener('resize', () => {
        if (!ready) {
            return
        }

        moveCapsule(false)
        globalThis.clearTimeout(resizeTimer)
        resizeTimer = globalThis.setTimeout(() => {
            slotHeight = 0
            refreshSlotHeight(true)
        }, 200)
    })

    document.fonts.addEventListener('loadingdone', () => {
        if (ready) {
            queueMeasure()
            moveCapsule(false)
        }
    })
}

function waitForLinks(): Promise<void> {
    return new Promise((resolve) => {
        const started = performance.now()

        const tick = (): void => {
            const hasGroup = !!document.querySelector('#linkblocks .link-group')
            const hidden = !!document.querySelector('#linkblocks.hidden')
            const timedOut = performance.now() - started > 4000

            if (hasGroup || hidden || timedOut) {
                resolve()
                return
            }

            requestAnimationFrame(tick)
        }

        tick()
    })
}

function onGroupClick(event: Event): void {
    const button = (event.target as HTMLElement | null)?.closest('button')

    if (!(button instanceof HTMLButtonElement) || button.classList.contains('add-group')) {
        return
    }

    if (!button.dataset.group) {
        return
    }

    event.preventDefault()
    event.stopImmediatePropagation()

    if (button.classList.contains('selected-group')) {
        toggleCollapsed()
        return
    }

    switchToGroup(button)
}

function onGroupWheel(event: Event): void {
    if (!mouseWheelOnGroups || !domlinkblocks?.classList.contains('with-groups')) {
        return
    }

    event.preventDefault()
    event.stopImmediatePropagation()

    const buttons = Array.from(
        document.querySelectorAll<HTMLButtonElement>('.link-title:not(.add-group)[data-group]'),
    )
    const index = buttons.findIndex((btn) => btn.classList.contains('selected-group'))
    const button = buttons[
        (index + ((event as WheelEvent).deltaY > 0 ? 1 : -1) + buttons.length) % buttons.length
    ]

    if (button) {
        switchToGroup(button)
    }
}

function switchToGroup(button: HTMLButtonElement): void {
    if (!domlinkblocks || !!domlinkblocks.dataset.folderid) {
        return
    }

    const gen = ++switchGen

    setCollapsed(false)
    markSelected(button)
    moveCapsule(true)
    applySelectedGroup(button, gen)
}

async function applySelectedGroup(button: HTMLButtonElement, gen: number): Promise<void> {
    const data = await storage.sync.get()

    if (gen !== switchGen || !domlinkblocks) {
        return
    }

    const group = button.dataset.group ?? data.linkgroups.groups[0]
    data.linkgroups.selected = group
    storage.sync.set(data)
    initblocks(data)
    applyCollapsedState()
    playEnterAnimation()

    refreshSlotHeight()
    moveCapsule(true)
}

function toggleCollapsed(): void {
    if (!domlinkblocks?.classList.contains('with-groups')) {
        return
    }

    switchGen += 1
    setCollapsed(!collapsed)
    applyCollapsedState()

    if (!collapsed) {
        playEnterAnimation()
    }
}

function setCollapsed(next: boolean): void {
    collapsed = next

    if (next) {
        localStorage.setItem(COLLAPSE_KEY, '1')
    } else {
        localStorage.removeItem(COLLAPSE_KEY)
    }
}

function applyCollapsedState(): void {
    if (!domlinkblocks) {
        return
    }

    const shouldCollapse = collapsed && domlinkblocks.classList.contains('with-groups')
    domlinkblocks.classList.toggle('addon-groups-collapsed', shouldCollapse)
}

function markSelected(button: HTMLButtonElement): void {
    for (const div of document.querySelectorAll<HTMLElement>('#link-mini button')) {
        div.classList.remove('selected-group')
    }

    button.classList.add('selected-group')
}

function playEnterAnimation(): void {
    if (!domlinkblocks || collapsed) {
        return
    }

    if (globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        domlinkblocks.classList.remove('addon-group-enter')
        return
    }

    domlinkblocks.classList.add('addon-group-enter')
    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            domlinkblocks?.classList.remove('addon-group-enter')
        })
    })
}

function ensureCapsule(mini: HTMLDivElement): void {
    const host = mini.querySelector('div')

    if (!host) {
        return
    }

    capsule = host.querySelector('.addon-group-capsule')

    if (!capsule) {
        capsule = document.createElement('span')
        capsule.className = 'addon-group-capsule'
        capsule.setAttribute('aria-hidden', 'true')
        host.prepend(capsule)
    }
}

function moveCapsule(animate: boolean): void {
    if (!(domlinkmini && capsule)) {
        return
    }

    const host = domlinkmini.querySelector('div')
    const selected = domlinkmini.querySelector<HTMLElement>('.link-title.selected-group')

    if (!(host && selected) || !domlinkblocks?.classList.contains('with-groups')) {
        setCapsuleReady(false)
        return
    }

    const width = `${selected.offsetWidth}px`
    const height = `${selected.offsetHeight}px`
    const transform = `translate(${selected.offsetLeft}px, ${selected.offsetTop}px)`

    if (!animate) {
        setCapsuleReady(false)
    }

    if (capsule.style.width !== width) {
        capsule.style.width = width
    }

    if (capsule.style.height !== height) {
        capsule.style.height = height
    }

    if (capsule.style.transform !== transform) {
        capsule.style.transform = transform
    }

    if (!animate) {
        requestAnimationFrame(() => {
            setCapsuleReady(true)
        })
        return
    }

    setCapsuleReady(true)
}

function setCapsuleReady(readyState: boolean): void {
    capsule?.classList.toggle('is-ready', readyState)
}

function queueMeasure(): void {
    if (measureQueued) {
        return
    }

    measureQueued = true
    requestAnimationFrame(() => {
        measureQueued = false
        refreshSlotHeight()
        applyCollapsedState()
    })
}

function refreshSlotHeight(premeasureAll = false): void {
    if (!domlinkblocks) {
        return
    }

    if (!domlinkblocks.classList.contains('with-groups') || domlinkblocks.classList.contains('hidden')) {
        slotHeight = 0
        domlinkblocks.style.removeProperty('--addon-group-slot-height')
        return
    }

    if (premeasureAll) {
        premeasureGroups().then((maxHeight) => {
            applySlotHeight(Math.max(slotHeight, maxHeight, measureSelectedGroup()))
            applyCollapsedState()
            moveCapsule(false)
        })
        return
    }

    applySlotHeight(Math.max(slotHeight, measureSelectedGroup()))
}

async function premeasureGroups(): Promise<number> {
    if (!domlinkblocks) {
        return 0
    }

    measuring = true

    const gen = switchGen
    const data = structuredClone(await storage.sync.get()) as Sync

    // Rebuilding the links now would undo a switch or close an open folder
    if (gen !== switchGen || domlinkblocks.dataset.folderid) {
        measuring = false
        return 0
    }

    const selected = data.linkgroups.selected
    const groups = data.linkgroups.groups.filter((group) => !data.linkgroups.pinned.includes(group))
    const previousVisibility = domlinkblocks.style.visibility
    let maxHeight = 0

    if (!document.body.classList.contains('loading')) {
        domlinkblocks.style.visibility = 'hidden'
    }

    try {
        for (const group of groups) {
            data.linkgroups.selected = group
            initblocks(data)
            maxHeight = Math.max(maxHeight, measureSelectedGroup())
        }

        data.linkgroups.selected = selected
        initblocks(data)
    } finally {
        domlinkblocks.style.visibility = previousVisibility
        measuring = false
    }

    return maxHeight
}

function measureSelectedGroup(): number {
    if (!domlinkblocks) {
        return 0
    }

    const group = domlinkblocks.querySelector<HTMLElement>('.link-group:not(.pinned)')

    if (!group) {
        return 0
    }

    const previous = domlinkblocks.style.getPropertyValue('--addon-group-slot-height')
    domlinkblocks.style.setProperty('--addon-group-slot-height', '0px')
    const height = group.offsetHeight

    if (previous) {
        domlinkblocks.style.setProperty('--addon-group-slot-height', previous)
    } else {
        domlinkblocks.style.removeProperty('--addon-group-slot-height')
    }

    return height
}

function applySlotHeight(height: number): void {
    if (!domlinkblocks || height <= 0) {
        return
    }

    slotHeight = height
    domlinkblocks.style.setProperty('--addon-group-slot-height', `${height}px`)
}

function readCollapsed(): boolean {
    return localStorage.getItem(COLLAPSE_KEY) === '1'
}
