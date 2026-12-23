import { isTypingTarget } from '../features/links/helpers.ts'

const OVERLAY_WIDGETS = new Set(['notes', 'quotes', 'pomodoro', 'searchbar'])

const notesContainer = document.getElementById('notes_container')
const quotesContainer = document.getElementById('quotes_container')
const pomodoroContainer = document.getElementById('pomodoro_container')
const searchContainer = document.getElementById('sb_container')
const searchInput = document.getElementById('searchbar') as HTMLInputElement | null

const POMODORO_FADE_MS = 220

let notesOpen = false
let pomodoroOpen = false
let searchOpen = false
let pomodoroFadeTimer: ReturnType<typeof setTimeout> | undefined
let popupWaits = 0

queueMicrotask(() => {
    mountDock()
    bindWidgetControls()
    watchWidgetState()
    syncWidgetChrome()
    stripOverlayWidgetsFromGrid()
})

function mountDock(): void {
    if (document.getElementById('addon-widget-dock')) {
        return
    }

    const dock = document.createElement('div')
    dock.id = 'addon-widget-dock'
    dock.innerHTML = `
        <button type="button" id="addon-search-toggle" title="Search (Ctrl+K)" aria-label="Search">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.6" cy="10.6" r="5.4" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M14.8 14.8 19.2 19.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
        </button>
        <button type="button" id="addon-pomodoro-toggle" title="Pomodoro" aria-label="Pomodoro">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="7.2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 13V9.4M9.2 3.8h5.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
        </button>
        <button type="button" id="addon-notes-toggle" title="Notes (Alt+Shift+N)" aria-label="Notes">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.8h7.2L17.8 8.4V19.2H7z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M14.1 4.9v3.6h3.5M9.2 12h5.6M9.2 15.2h4.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
        </button>
    `
    document.body.appendChild(dock)

    if (!document.getElementById('addon-search-backdrop')) {
        const backdrop = document.createElement('div')
        backdrop.id = 'addon-search-backdrop'
        document.body.appendChild(backdrop)
    }
}

function bindWidgetControls(): void {
    document.getElementById('addon-notes-toggle')?.addEventListener('click', () => {
        setNotesOpen(!notesOpen)
    })

    document.getElementById('addon-pomodoro-toggle')?.addEventListener('click', () => {
        setPomodoroOpen(!pomodoroOpen)
    })

    document.getElementById('addon-search-toggle')?.addEventListener('click', () => {
        setSearchOpen(!searchOpen)
    })

    document.getElementById('addon-search-backdrop')?.addEventListener('pointerdown', () => {
        setSearchOpen(false)
    })

    document.addEventListener('pointerdown', (event) => {
        const inside = event.composedPath().some((node) => {
            return node instanceof Element &&
                node.matches('#notes_container, #addon-widget-dock, #settings, #show-settings, #contextmenu')
        })

        if (notesOpen && !inside) {
            setNotesOpen(false)
        }
    })

    // The mixer sits above these, so only one of them stays open
    document.addEventListener('addon-soundscape-open', () => {
        setNotesOpen(false)
        setSearchOpen(false)
    })

    document.addEventListener('keydown', onWidgetKeydown, true)
}

function watchWidgetState(): void {
    const observer = new MutationObserver(() => {
        syncWidgetChrome()
        queuePopupLayout()
    })

    for (const node of [notesContainer, quotesContainer, pomodoroContainer, searchContainer]) {
        if (node) {
            observer.observe(node, { attributes: true, attributeFilter: ['class'] })
        }
    }

    const gridObserver = new MutationObserver(() => {
        stripOverlayWidgetsFromGrid()
    })

    gridObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })

    // Quotes and the group bar clear the popup by its real box
    watchPopupLayout()
}

const POPUP_GAP = 12
let popupLayoutQueued = false

function watchPopupLayout(): void {
    const popup = document.getElementById('popup')
    // Scripts can run before the end of the page, where the popup sits, is parsed
    if (!popup) {
        if (popupWaits < 40) {
            popupWaits++
            globalThis.setTimeout(watchPopupLayout, 50)
        }
        return
    }

    const publish = (): void => {
        // On body, because the quotes element gets replaced during startup
        const height = popup.classList.contains('shown') ? popup.offsetHeight : 0
        document.body.style.setProperty('--addon-popup-height', `${height}px`)
        queuePopupLayout()
    }

    publish()
    new ResizeObserver(publish).observe(popup)
    new MutationObserver(publish).observe(popup, { attributes: true, attributeFilter: ['class'] })

    const linkblocks = document.getElementById('linkblocks')
    if (linkblocks) {
        new ResizeObserver(queuePopupLayout).observe(linkblocks)
        new MutationObserver(queuePopupLayout).observe(linkblocks, {
            attributes: true,
            attributeFilter: ['class', 'style'],
            childList: true,
            subtree: true,
        })
    }

    const quotes = document.getElementById('quotes_container')
    if (quotes) {
        new ResizeObserver(queuePopupLayout).observe(quotes)
    }

    globalThis.addEventListener('resize', queuePopupLayout, { passive: true })
}

function queuePopupLayout(): void {
    if (popupLayoutQueued) {
        return
    }

    popupLayoutQueued = true
    requestAnimationFrame(() => {
        popupLayoutQueued = false
        placeAroundPopup()
    })
}

function placeAroundPopup(): void {
    const body = document.body
    const popup = document.getElementById('popup')
    const quotes = document.getElementById('quotes_container')
    const linkblocks = document.getElementById('linkblocks')
    const mini = document.getElementById('link-mini')
    const weather = document.getElementById('weather')

    body.classList.remove('addon-popup-tight-slot')
    body.style.removeProperty('--addon-quotes-left')
    body.style.removeProperty('--addon-quotes-right')
    body.style.removeProperty('--addon-quotes-bottom')

    if (!popup?.classList.contains('shown')) {
        body.style.setProperty('--addon-group-lift', '0px')
        return
    }

    const popupBox = popup.getBoundingClientRect()
    if (popupBox.width < 1 || popupBox.height < 1) {
        return
    }

    placeQuotesAroundPopup(popupBox, quotes)
    placeGroupsAroundPopup(popupBox, quotes, linkblocks, mini, weather)
}

function placeQuotesAroundPopup(popupBox: DOMRect, quotes: HTMLElement | null): void {
    if (!quotes || quotes.classList.contains('hidden')) {
        return
    }

    const quotesBox = quotes.getBoundingClientRect()
    if (!boxesOverlap(popupBox, quotesBox, POPUP_GAP)) {
        return
    }

    const viewWidth = globalThis.innerWidth
    const viewHeight = globalThis.innerHeight
    const phone = viewWidth <= 600
    const font = bodyFontPx()
    const edge = (phone ? 2.75 : 6) * font
    const rightClear = phone ? edge : Math.max(edge, 5.5 * font)
    const roomRight = viewWidth - (popupBox.right + POPUP_GAP) - rightClear
    const minQuotes = Math.min(Math.max(quotesBox.width, 1), 12 * font)

    if (roomRight >= minQuotes && popupBox.right + POPUP_GAP < viewWidth * 0.72) {
        const left = Math.ceil(popupBox.right + POPUP_GAP)
        const centeredLeft = (viewWidth - quotesBox.width) / 2

        if (left <= centeredLeft) {
            return
        }

        // Keep the quotes centered when both sides can still clear the popup
        if (viewWidth - left - left >= minQuotes) {
            document.body.style.setProperty('--addon-quotes-left', `${left}px`)
            document.body.style.setProperty('--addon-quotes-right', `${left}px`)

            const centered = quotes.getBoundingClientRect()
            if (!boxesOverlap(popupBox, centered, POPUP_GAP)) {
                return
            }

            document.body.style.removeProperty('--addon-quotes-left')
            document.body.style.removeProperty('--addon-quotes-right')
        }

        document.body.style.setProperty('--addon-quotes-left', `${left}px`)
        document.body.style.setProperty('--addon-quotes-right', `${Math.ceil(rightClear)}px`)

        const moved = quotes.getBoundingClientRect()
        if (!boxesOverlap(popupBox, moved, POPUP_GAP)) {
            return
        }

        document.body.style.removeProperty('--addon-quotes-left')
        document.body.style.removeProperty('--addon-quotes-right')
    }

    const bottom = Math.ceil(viewHeight - popupBox.top + POPUP_GAP)
    document.body.style.setProperty('--addon-quotes-bottom', `${bottom}px`)
}

function placeGroupsAroundPopup(
    popupBox: DOMRect,
    quotes: HTMLElement | null,
    linkblocks: HTMLElement | null,
    mini: HTMLElement | null,
    weather: HTMLElement | null,
): void {
    if (!linkblocks?.classList.contains('with-groups') || !mini) {
        return
    }

    // Measure the untransformed layout. A transform can lag behind the CSS variable.
    const applied = appliedLift(linkblocks)
    let miniBox = layoutRect(mini.getBoundingClientRect(), applied)
    const quotesBox = quotes && !quotes.classList.contains('hidden') ? quotes.getBoundingClientRect() : null
    const hitsPopup = boxesOverlap(miniBox, popupBox, POPUP_GAP)
    const hitsQuotes = !!quotesBox && boxesOverlap(miniBox, quotesBox, POPUP_GAP)

    if (!hitsPopup && !hitsQuotes) {
        document.body.style.setProperty('--addon-group-lift', '0px')
        return
    }

    let obstacleTop = popupBox.top
    if (quotesBox && boxesOverlapX(miniBox, quotesBox, POPUP_GAP)) {
        obstacleTop = Math.min(obstacleTop, quotesBox.top)
    }

    let lift = miniBox.bottom - obstacleTop + POPUP_GAP
    if (lift <= 0) {
        document.body.style.setProperty('--addon-group-lift', '0px')
        return
    }

    // The weather box is taller than its text, so the floor follows the visible lines
    const weatherBottom = weather && !weather.classList.contains('he_hidden') ? visibleBottom(weather) : 0
    let blocksBox = layoutRect(linkblocks.getBoundingClientRect(), applied)
    let gap = POPUP_GAP

    if (weatherBottom > 0 && blocksBox.top - lift < weatherBottom + gap) {
        document.body.classList.add('addon-popup-tight-slot')
        gap = 4
        miniBox = layoutRect(mini.getBoundingClientRect(), applied)
        blocksBox = layoutRect(linkblocks.getBoundingClientRect(), applied)
        obstacleTop = popupBox.top
        if (quotesBox && boxesOverlapX(miniBox, quotesBox, gap)) {
            obstacleTop = Math.min(obstacleTop, quotesBox.top)
        }
        lift = miniBox.bottom - obstacleTop + gap
    }

    if (weatherBottom > 0) {
        lift = Math.min(lift, Math.max(0, blocksBox.top - (weatherBottom + gap)))
    }

    document.body.style.setProperty('--addon-group-lift', `${Math.max(0, Math.ceil(lift))}px`)
}

function boxesOverlap(a: DOMRect, b: DOMRect, gap: number): boolean {
    return a.left < b.right + gap && b.left < a.right + gap && a.top < b.bottom + gap && b.top < a.bottom + gap
}

function boxesOverlapX(a: DOMRect, b: DOMRect, gap: number): boolean {
    return a.left < b.right + gap && b.left < a.right + gap
}

function appliedLift(linkblocks: HTMLElement): number {
    const transform = getComputedStyle(linkblocks).transform
    if (!transform || transform === 'none') {
        return 0
    }

    const matrix = transform.match(/^matrix\((.+)\)$/)
    if (!matrix) {
        return 0
    }

    const shift = Number.parseFloat(matrix[1].split(',')[5] ?? '0')
    return Number.isFinite(shift) ? -shift : 0
}

function layoutRect(rect: DOMRect, lift: number): DOMRect {
    return new DOMRect(rect.x, rect.y + lift, rect.width, rect.height)
}

function visibleBottom(element: HTMLElement): number {
    const box = element.getBoundingClientRect()
    let bottom = box.height > 0 ? box.top : 0

    for (const child of element.querySelectorAll('*')) {
        const rect = child.getBoundingClientRect()
        if (rect.height > 0 && rect.width > 0) {
            bottom = Math.max(bottom, rect.bottom)
        }
    }

    return bottom
}

function bodyFontPx(): number {
    const value = Number.parseFloat(getComputedStyle(document.body).fontSize)
    return Number.isFinite(value) ? value : 16
}

function onWidgetKeydown(event: KeyboardEvent): void {
    if (isComposingEvent(event)) {
        return
    }

    if (event.code === 'Escape' && (searchOpen || notesOpen || pomodoroOpen)) {
        // Bonjourr closes its own context menu first
        if (document.querySelector('#contextmenu[open]')) {
            return
        }

        if (event.repeat) {
            // Holding the key only closes one layer
        } else if (pomodoroOpen) {
            setPomodoroOpen(false)
        } else if (searchOpen) {
            setSearchOpen(false)
        } else {
            setNotesOpen(false)
        }

        event.preventDefault()
        event.stopImmediatePropagation()
        return
    }

    if (isSearchHotkey(event)) {
        const typingElsewhere = isTypingTarget(event.target) && event.target !== searchInput
        if (!searchEnabled() || pomodoroOpen || typingElsewhere) {
            return
        }

        event.preventDefault()
        event.stopImmediatePropagation()

        if (!event.repeat) {
            setSearchOpen(!searchOpen)
        }
        return
    }

    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (searchOpen || pomodoroOpen || isTypingTarget(event.target) || !searchEnabled()) {
            return
        }

        event.preventDefault()
        event.stopImmediatePropagation()
        setSearchOpen(true)
        return
    }

    if (
        event.altKey &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        event.code === 'KeyN'
    ) {
        const typingElsewhere = isTypingTarget(event.target) && !notesContainer?.contains(event.target as Node)
        if (typingElsewhere || pomodoroOpen || event.repeat || notesContainer?.classList.contains('hidden')) {
            return
        }

        event.preventDefault()
        setNotesOpen(!notesOpen)
    }
}

function isComposingEvent(event: KeyboardEvent): boolean {
    return event.isComposing || event.keyCode === 229
}

function isSearchHotkey(event: KeyboardEvent): boolean {
    return event.code === 'KeyK' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
}

function searchEnabled(): boolean {
    return !!searchContainer && !searchContainer.classList.contains('hidden')
}

function focusSearchInput(): void {
    const focus = () => {
        if (!searchOpen) {
            return
        }

        searchInput?.focus()
        searchInput?.select()
    }

    requestAnimationFrame(focus)
    setTimeout(focus, 0)
    setTimeout(focus, 40)
}

function setNotesOpen(open: boolean): void {
    notesOpen = open && !notesContainer?.classList.contains('hidden')
    document.body.classList.toggle('addon-notes-open', notesOpen)
    document.getElementById('addon-notes-toggle')?.classList.toggle('is-active', notesOpen)

    if (notesOpen) {
        document.dispatchEvent(new Event('addon-overlay-open'))
        setSearchOpen(false)
        focusNotesEditor()
    }
}

// The panel stays hidden until its transition starts, and hidden elements cannot take focus
function focusNotesEditor(): void {
    const focus = () => {
        if (notesOpen && !notesContainer?.contains(document.activeElement)) {
            notesContainer?.querySelector<HTMLElement>('#pocket-editor [contenteditable="true"]')?.focus()
        }
    }

    requestAnimationFrame(focus)
    globalThis.setTimeout(focus, 40)
}

function setPomodoroOpen(open: boolean): void {
    pomodoroOpen = open && !pomodoroContainer?.classList.contains('hidden')
    document.getElementById('addon-pomodoro-toggle')?.classList.toggle('is-active', pomodoroOpen)
    globalThis.clearTimeout(pomodoroFadeTimer)

    if (pomodoroOpen) {
        setNotesOpen(false)
        setSearchOpen(false)
        document.body.classList.add('addon-pomodoro-shown')
        revealPomodoro()
        return
    }

    document.body.classList.remove('addon-pomodoro-open')
    hidePomodoroChrome()
}

function pomodoroFadeMs(): number {
    return globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : POMODORO_FADE_MS
}

function revealPomodoro(): void {
    const show = () => {
        if (pomodoroOpen) {
            document.body.classList.add('addon-pomodoro-open')
        }
    }

    if (pomodoroFadeMs() === 0) {
        show()
        return
    }

    pomodoroFadeTimer = globalThis.setTimeout(show, pomodoroFadeMs())
}

function hidePomodoroChrome(): void {
    const hide = () => {
        if (!pomodoroOpen) {
            document.body.classList.remove('addon-pomodoro-shown')
        }
    }

    if (pomodoroFadeMs() === 0) {
        hide()
        return
    }

    pomodoroFadeTimer = globalThis.setTimeout(hide, pomodoroFadeMs())
}

function setSearchOpen(open: boolean): void {
    searchOpen = open && searchEnabled()
    document.body.classList.toggle('addon-search-open', searchOpen)
    document.getElementById('addon-search-toggle')?.classList.toggle('is-active', searchOpen)

    if (searchOpen) {
        document.dispatchEvent(new Event('addon-overlay-open'))
        setNotesOpen(false)
        focusSearchInput()
        return
    }

    searchInput?.blur()
    document.getElementById('sb-suggestions')?.classList.remove('shown')
}

function syncWidgetChrome(): void {
    const notesOn = !!notesContainer && !notesContainer.classList.contains('hidden')
    const pomodoroOn = !!pomodoroContainer && !pomodoroContainer.classList.contains('hidden')
    const searchOn = searchEnabled()

    document.getElementById('addon-notes-toggle')?.classList.toggle('is-available', notesOn)
    document.getElementById('addon-pomodoro-toggle')?.classList.toggle('is-available', pomodoroOn)
    document.getElementById('addon-search-toggle')?.classList.toggle('is-available', searchOn)

    if (!notesOn && notesOpen) {
        setNotesOpen(false)
    }

    if (!pomodoroOn && pomodoroOpen) {
        setPomodoroOpen(false)
    }

    if (!searchOn && searchOpen) {
        setSearchOpen(false)
    }
}

function stripOverlayWidgetsFromGrid(): void {
    const current = document.documentElement.style.getPropertyValue('--grid').trim()

    if (!current) {
        return
    }

    const next = stripGridAreas(current)

    if (!next || next === current) {
        return
    }

    document.documentElement.style.setProperty('--grid', next)
}

function stripGridAreas(value: string): string {
    const rows = [...value.matchAll(/'([^']*)'/g)].map((match) => match[1].trim().split(/\s+/))

    if (rows.length === 0) {
        return value
    }

    const stripped = rows
        .map((row) => row.map((cell) => OVERLAY_WIDGETS.has(cell) ? '.' : cell))
        .filter((row) => row.some((cell) => cell !== '.'))

    if (stripped.length === 0) {
        return value
    }

    return stripped.map((row) => `'${row.join(' ')}'`).join(' ')
}
