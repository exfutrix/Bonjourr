export type RaindropTexture = TexImageSource | ImageData

export interface RaindropFxOptions {
    canvas: HTMLCanvasElement
    width?: number
    height?: number
    background?: string | RaindropTexture
    backgroundBlurSteps?: number
    mist?: boolean
}

export interface RaindropFxLiveOptions {
    spawnInterval: [number, number]
    spawnSize: [number, number]
    spawnLimit: number
    dropletsPerSeconds: number
    dropletSize: [number, number]
    trailDistance: [number, number]
    gravity: number
    evaporate: number
}

export interface RaindropTime {
    dt: number
    total: number
}

declare class RaindropFX {
    options: RaindropFxLiveOptions
    simulator: {
        raindrops: unknown[]
        update(time: RaindropTime): void
    }
    renderer: {
        loadAssets(): Promise<void>
        render(raindrops: unknown[], time: RaindropTime): void
    }
    constructor(options: RaindropFxOptions)
    resize(width: number, height: number): void
    setBackground(background: string | RaindropTexture): Promise<void>
}

export default RaindropFX
