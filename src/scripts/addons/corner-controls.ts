const MAGNET_LIMIT = 2.5

queueMicrotask(() => {
    bindCornerControls()
})

function bindCornerControls(): void {
    const buttons = document.querySelectorAll<HTMLElement>('#show-settings button, #addon-widget-dock button')

    for (const button of buttons) {
        bindMagnet(button)
    }
}

function bindMagnet(button: HTMLElement): void {
    if (button.dataset.magnetBound === 'true') {
        return
    }

    button.dataset.magnetBound = 'true'

    button.addEventListener('pointermove', (event) => {
        if (globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            return
        }

        const rect = button.getBoundingClientRect()
        const x = clamp(((event.clientX - rect.left) / rect.width - 0.5) * MAGNET_LIMIT * 2)
        const y = clamp(((event.clientY - rect.top) / rect.height - 0.5) * MAGNET_LIMIT * 2)

        button.style.setProperty('--magnet-x', `${x.toFixed(2)}px`)
        button.style.setProperty('--magnet-y', `${y.toFixed(2)}px`)
    })

    button.addEventListener('pointerleave', () => {
        button.style.setProperty('--magnet-x', '0px')
        button.style.setProperty('--magnet-y', '0px')
    })
}

function clamp(value: number): number {
    return Math.max(-MAGNET_LIMIT, Math.min(MAGNET_LIMIT, value))
}
