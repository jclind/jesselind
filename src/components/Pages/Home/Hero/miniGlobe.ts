import { HOME_LON } from './globeHandoff'

/**
 * The home page's globe icon: the travel page's globe at icon size, drawn
 * without a geo library. Loaded after first paint by WireframeGlobe, which
 * shows its wireframe until this is ready.
 *
 * The camera's tilt never changes, so every pixel's latitude, and its
 * longitude relative to the centre, can be worked out once on mount. A frame
 * of the turn then only adds the centre longitude and reads the grid from
 * public/geo/mini-globe*.json (see scripts/build-mini-globe.mjs). That's
 * about 7,000 samples a frame at 2x, against clipping 177 polygons at the
 * horizon.
 *
 * What was dropped at this size: the hairline borders, which turned to grey
 * mush, and the graticule, which only showed as noise. Unvisited land is a dim
 * fill instead of an outline, which reads the same at 43px.
 */

export type MiniGlobeData = { w: number; h: number; runs: number[] }

/**
 * The limb's radius as a share of the box: the wireframe's outer circle, 26 of
 * its 64 units, so the drawn globe is 43px across in the 52px box.
 */
const LIMB = 26 / 64

/** The travel globe's resting view: the North Atlantic, tilted 30 degrees. */
const TILT = 30
/** Degrees per second, the same steady turn as the travel globe. */
const SPIN = 6
/** Easing time constants in ms: speed down, speed up, and the hover brighten. */
const EASE_DOWN = 100
const EASE_UP = 200
const EASE_LIGHT = 120

/**
 * Greys at rest and on hover, by class: ocean, land, visited, then the limb.
 * Ocean is the travel globe's $sphere and the limb starts at the site's
 * $border-color, like the wire did. Visited land sits a step under
 * $secondary-text at rest and goes past it on hover, so hovering still reads
 * as the icon lighting up the way the wire did.
 */
const REST = [8, 34, 150, 0x31]
const LIT = [8, 58, 220, 0x8a]

export type MiniGlobe = {
  stop: () => void
  /** The centre longitude now, for handing to the travel globe. */
  lon: () => number
  /** Jumps to a longitude and draws it at once, for a hand-off back. */
  setLon: (lon: number) => void
  /**
   * Stops the turn dead while true; false eases it back up to speed. For the
   * length of the transition back (see whenLanded in globeHandoff.ts).
   */
  hold: (on: boolean) => void
}

/** `lon` starts the turn somewhere other than HOME, for a hand-off. */
export const mountMiniGlobe = (
  canvas: HTMLCanvasElement,
  data: MiniGlobeData,
  lon = HOME_LON
): MiniGlobe | null => {
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  // The box comes from CSS (see $box in WireframeGlobe.module.scss).
  const SIZE = canvas.clientWidth || 52
  const R = LIMB * SIZE
  const { w: W, h: H } = data
  const grid = new Uint8Array(W * H)
  let at = 0
  for (const r of data.runs) {
    const len = Math.floor(r / 3)
    grid.fill(r % 3, at, at + len)
    at += len
  }

  // Backing store and samples. Supersampled for antialiasing: 3x3 per pixel
  // at 1x, 2x2 from 2x up, where the pixels are already small.
  const dpr = Math.min(window.devicePixelRatio || 1, 3)
  const N = Math.round(SIZE * dpr)
  canvas.width = N
  canvas.height = N
  const S = dpr >= 2 ? 2 : 3
  const scale = N / SIZE
  const sinT = Math.sin((TILT * Math.PI) / 180)
  const cosT = Math.cos((TILT * Math.PI) / 180)

  // Per covered pixel: its index, how many samples land on the disc, and
  // where its samples start. Per sample: the grid row, and its longitude
  // offset from the centre plus 540 degrees, which keeps the sum positive for
  // `% W`, in cells. Less half a cell, because interpolation treats a cell's
  // value as sitting at its centre.
  const perDeg = W / 360
  const pixels: number[] = []
  const counts: number[] = []
  const rows: number[] = []
  const nextRows: number[] = []
  const rowMix: number[] = []
  const offsets: number[] = []
  for (let py = 0; py < N; py++) {
    for (let px = 0; px < N; px++) {
      let inside = 0
      for (let i = 0; i < S; i++) {
        for (let j = 0; j < S; j++) {
          const u = ((px + (j + 0.5) / S) / scale - SIZE / 2) / R
          const v = -((py + (i + 0.5) / S) / scale - SIZE / 2) / R
          const rho2 = u * u + v * v
          if (rho2 > 1) continue
          const z = Math.sqrt(1 - rho2)
          // Inverse orthographic, centred on longitude 0 at the tilt.
          const lat = (Math.asin(z * sinT + v * cosT) * 180) / Math.PI
          const dLon = (Math.atan2(u, z * cosT - v * sinT) * 180) / Math.PI
          // Two rows and the mix between them, so coasts stay smooth along a
          // parallel too once the icon is big enough for a cell to show.
          const y = Math.min(H - 1, Math.max(0, (90 - lat) * perDeg - 0.5))
          const r0 = Math.floor(y)
          rows.push(r0 * W)
          nextRows.push(Math.min(H - 1, r0 + 1) * W)
          rowMix.push(y - r0)
          offsets.push((dLon + 540) * perDeg - 0.5)
          inside++
        }
      }
      if (inside) {
        pixels.push(py * N + px)
        counts.push(inside)
      }
    }
  }
  const full = S * S
  const image = ctx.createImageData(N, N)
  const px = image.data

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const anchor = canvas.parentElement
  const state = {
    lon,
    speed: reduced.matches ? 0 : 1,
    light: 0,
    hover: anchor?.matches(':hover') ?? false,
    onScreen: true,
    held: false,
    raf: 0,
    last: 0,
  }
  const greys = [0, 0, 0, 0]

  const draw = () => {
    for (let k = 0; k < 4; k++) greys[k] = REST[k] + (LIT[k] - REST[k]) * state.light
    // Read between cells, so the turn glides rather than stepping a whole
    // cell every tenth of a second, and edges are soft rather than stepped.
    const lon = state.lon * perDeg
    let s = 0
    for (let p = 0; p < pixels.length; p++) {
      const n = counts[p]
      let sum = 0
      for (let end = s + n; s < end; s++) {
        const x = offsets[s] + lon
        const c = Math.floor(x)
        const f = x - c
        const a = c % W
        const b = (c + 1) % W
        const r0 = rows[s]
        const r1 = nextRows[s]
        const top = greys[grid[r0 + a]] * (1 - f) + greys[grid[r0 + b]] * f
        const bottom = greys[grid[r1 + a]] * (1 - f) + greys[grid[r1 + b]] * f
        sum += top + (bottom - top) * rowMix[s]
      }
      const o = pixels[p] * 4
      const g = sum / n
      px[o] = px[o + 1] = px[o + 2] = g
      px[o + 3] = (255 * n) / full
    }
    ctx.putImageData(image, 0, 0)
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    ctx.beginPath()
    ctx.arc(SIZE / 2, SIZE / 2, R, 0, Math.PI * 2)
    ctx.lineWidth = 1
    const l = greys[3]
    ctx.strokeStyle = `rgb(${l},${l},${l})`
    ctx.stroke()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
  }

  const turning = () => !reduced.matches && state.onScreen && !document.hidden && !state.held

  const tick = (now: number) => {
    const dt = state.last ? Math.min(now - state.last, 100) : 16
    state.last = now
    // Hover only brightens. The travel page slows its turn under the pointer
    // so a country can be picked; the icon is one link, so it keeps going.
    const goal = turning() ? 1 : 0
    const tau = goal < state.speed ? EASE_DOWN : EASE_UP
    state.speed += (goal - state.speed) * (1 - Math.exp(-dt / tau))
    if (Math.abs(goal - state.speed) < 0.002) state.speed = goal
    state.lon -= (SPIN * state.speed * dt) / 1000
    if (state.lon < -180) state.lon += 360

    const lit = state.hover ? 1 : 0
    state.light = reduced.matches
      ? lit
      : state.light + (lit - state.light) * (1 - Math.exp(-dt / EASE_LIGHT))
    if (Math.abs(lit - state.light) < 0.005) state.light = lit

    draw()
    // Stop the loop outright when nothing is changing, so an offscreen or
    // reduced-motion globe costs nothing until something wakes it.
    state.raf = state.speed > 0 || state.light !== lit || goal > 0 ? requestAnimationFrame(tick) : 0
    if (!state.raf) state.last = 0
  }
  const wake = () => {
    if (!state.raf && state.onScreen && !document.hidden) state.raf = requestAnimationFrame(tick)
  }

  const io = new IntersectionObserver(entries => {
    state.onScreen = entries[entries.length - 1].isIntersecting
    if (!state.onScreen) {
      // Offscreen there is nothing to ease toward, so stop dead.
      cancelAnimationFrame(state.raf)
      state.raf = 0
      state.last = 0
    } else wake()
  })
  io.observe(canvas)

  const onVisibility = () => {
    if (document.hidden) {
      cancelAnimationFrame(state.raf)
      state.raf = 0
      state.last = 0
    } else wake()
  }
  const onEnter = () => {
    state.hover = true
    wake()
  }
  const onLeave = () => {
    state.hover = false
    wake()
  }
  const onMotion = () => {
    if (reduced.matches) state.lon = HOME_LON
    wake()
  }
  document.addEventListener('visibilitychange', onVisibility)
  anchor?.addEventListener('pointerenter', onEnter)
  anchor?.addEventListener('pointerleave', onLeave)
  reduced.addEventListener('change', onMotion)

  draw()
  wake()

  const stop = () => {
    cancelAnimationFrame(state.raf)
    io.disconnect()
    document.removeEventListener('visibilitychange', onVisibility)
    anchor?.removeEventListener('pointerenter', onEnter)
    anchor?.removeEventListener('pointerleave', onLeave)
    reduced.removeEventListener('change', onMotion)
  }
  // TEMPORARY, for the frame log (globeHandoff.ts): remove before merging.
  ;(window as Window & { __globeLon?: () => number }).__globeLon = () => state.lon
  return {
    stop,
    lon: () => state.lon,
    setLon: (next: number) => {
      state.lon = next
      draw()
    },
    hold: (on: boolean) => {
      state.held = on
      if (on) state.speed = 0
      wake()
    },
  }
}
