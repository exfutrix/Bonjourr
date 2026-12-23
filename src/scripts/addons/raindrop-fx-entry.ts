// @ts-types="./vendor/raindrop-fx/index.d.ts"
import RaindropFX from './vendor/raindrop-fx/index.js'

const host = globalThis as typeof globalThis & { RaindropFX?: typeof RaindropFX }
host.RaindropFX = RaindropFX
