import { geoArea, geoBounds, geoContains } from 'd3-geo'
import type { TravelCountryType, TravelPlaceType } from '../../../assets/data/travel'

/** ISO numeric for the United States. */
export const US = '840'

/** An island smaller than this share of the biggest one is an outlier. */
const OUTLIER = 0.02

/**
 * Drops distant specks from the shape the camera frames, so Japan's Ryukyu
 * chain doesn't push the four main islands into a corner. An island is kept if
 * it is a serious size or a pin sits on it. On the globe this only decides the
 * framing: everything is still drawn.
 */
const trimOutliers = (
  geometry: GeoJSON.Geometry,
  places: TravelPlaceType[]
): GeoJSON.Geometry => {
  if (geometry.type !== 'MultiPolygon') return geometry
  const areas = geometry.coordinates.map(coordinates =>
    geoArea({ type: 'Polygon', coordinates })
  )
  const largest = Math.max(...areas)
  const kept = geometry.coordinates.filter((coordinates, i) => {
    if (areas[i] >= largest * OUTLIER) return true
    const polygon: GeoJSON.Polygon = { type: 'Polygon', coordinates }
    return places.some(place => geoContains(polygon, [place.lng, place.lat]))
  })
  return kept.length ? { type: 'MultiPolygon', coordinates: kept } : geometry
}

/**
 * The conterminous US. Alaska would put the camera over Canada, and the
 * states file has no pins to pull the frame back.
 */
// The contiguous US as points round its edge: the corners of its coasts and
// borders. A box from 25°N to 49°N frames open Pacific and Gulf at its
// corners, and its great-circle edges bow north into Canada.
const US_FRAME: GeoJSON.MultiPoint = {
  type: 'MultiPoint',
  coordinates: [
    [-124.7, 48.4],
    [-124.2, 42],
    [-120.6, 34.6],
    [-117.1, 32.5],
    [-111, 31.3],
    [-106.5, 31.8],
    [-97.4, 25.9],
    [-94, 29.7],
    [-89.4, 29],
    [-82.6, 27.5],
    [-80.4, 25.1],
    [-81.4, 30.7],
    [-75.5, 35.2],
    [-74, 40.5],
    [-70, 41.6],
    [-67, 44.8],
    [-69.2, 47.4],
    [-83, 46],
    [-95.2, 49.4],
    [-108, 49],
    [-123, 49],
  ],
}

/**
 * What the camera frames for a country: its trimmed shape plus its pins, as
 * one collection the projection can measure. Uses the 110m shape off the world
 * map, so the flight can start before the 50m file arrives.
 */
export const frameFor = (
  country: TravelCountryType,
  shape: GeoJSON.Geometry | null
): GeoJSON.FeatureCollection => {
  const places = country.places ?? []
  const geometry: GeoJSON.Geometry | null =
    country.id === US ? US_FRAME : shape ? trimOutliers(shape, places) : null
  const features: GeoJSON.Feature[] = []
  if (geometry) features.push({ type: 'Feature', properties: {}, geometry })
  if (places.length) {
    features.push({
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'MultiPoint',
        coordinates: places.map(p => [p.lng, p.lat]),
      },
    })
  }
  return { type: 'FeatureCollection', features }
}

/** The middle of a frame's lon/lat box, which is where the camera points. */
export const centreOf = (frame: GeoJSON.FeatureCollection): [number, number] => {
  const [[x0, y0], [x1, y1]] = geoBounds(frame)
  // A box that crosses the antimeridian comes back with x0 > x1.
  const span = x1 >= x0 ? x1 - x0 : x1 + 360 - x0
  let lon = x0 + span / 2
  if (lon > 180) lon -= 360
  return [lon, (y0 + y1) / 2]
}

// ---------------------------------------------------------------------------
// Route legs, drawn as a shaft plus a chevron in path data rather than with a
// marker: the route uses non-scaling-stroke, and a marker would keep its own
// size while the line held at 1px. Units here are CSS pixels, because the
// globe's viewBox matches its box one to one.
// ---------------------------------------------------------------------------

/**
 * How far a leg stops short of the city at each end: enough that the line
 * reads as running between the dots rather than through them, and that the
 * arrowhead lands clear of the next city's name.
 */
const TRIM = 9
/** Arrowhead half-length. */
const HEAD = 7
/** Arrowhead half-angle, radians. Narrow enough to read at a 1px stroke. */
const SPREAD = 0.42
/** Below this a leg is shorter than the two dots it runs between. */
const MIN_LEG = 8

export type Point = [number, number]

export const leg = ([ax, ay]: Point, [bx, by]: Point) => {
  const dx = bx - ax
  const dy = by - ay
  const length = Math.hypot(dx, dy)
  if (length < MIN_LEG) return null

  // A short leg shrinks its trim and its arrowhead rather than being dropped,
  // or Tokyo to Okutama (50km) would leave a hole in the itinerary.
  const scale = Math.min(1, length / (TRIM * 2 + HEAD))
  const trim = TRIM * scale
  const head = HEAD * scale

  const ux = dx / length
  const uy = dy / length
  const from: Point = [ax + ux * trim, ay + uy * trim]
  const to: Point = [bx - ux * trim, by - uy * trim]

  const angle = Math.atan2(uy, ux)
  const wing = (turn: number): Point => [
    to[0] - head * Math.cos(angle + turn),
    to[1] - head * Math.sin(angle + turn),
  ]
  const [lx, ly] = wing(SPREAD)
  const [rx, ry] = wing(-SPREAD)

  return {
    shaft: `M${from[0]},${from[1]}L${to[0]},${to[1]}`,
    head: `M${lx},${ly}L${to[0]},${to[1]}L${rx},${ry}`,
  }
}

// ---------------------------------------------------------------------------
// Placement for city names beside their dots. Each name tries spots round its
// dot, near first, then further out on a short leader line, and takes the one
// that covers no other name, no dot and the fewest route legs. Nothing is
// dropped: a name that finds no clear spot takes the least bad one.
// ---------------------------------------------------------------------------

export type Rect = { left: number; top: number; right: number; bottom: number }
export type Segment = [number, number, number, number]
export type Placed = { left: number; top: number; leader: boolean }

export type PlaceOptions = {
  width: number
  height: number
  /** Boxes keep this far inside the area. */
  inset: number
  /** Space kept clear round every box. */
  gap: number
  /** The first ring of spots, this far from the anchor. */
  near: number
  /** Try the box centred on its anchor before anything else. */
  centred?: boolean
  /** Points no box may cover, besides each box's own anchor. */
  dots?: { x: number; y: number }[]
  /** Lines a box should not sit on, like route legs. */
  segments?: Segment[]
  /** Areas no box may enter, like the locator in the corner. */
  keepOut?: Rect[]
}

// Right, left, above, below, then the diagonals.
const DIRECTIONS: [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, -1],
  [0, 1],
  [1, -1],
  [-1, -1],
  [1, 1],
  [-1, 1],
]
/** Further rings, added to `near`, each one reached by a leader line. */
const RINGS = [0, 14, 30, 50, 74]
const DOT_R = 4

const area = (a: Rect, b: Rect, gap: number) => {
  const w = Math.min(a.right + gap, b.right) - Math.max(a.left - gap, b.left)
  const h = Math.min(a.bottom + gap, b.bottom) - Math.max(a.top - gap, b.top)
  return w > 0 && h > 0 ? w * h : 0
}

/** Whether a segment crosses a rectangle, by clipping it (Liang-Barsky). */
export const crosses = ([x0, y0, x1, y1]: Segment, r: Rect) => {
  const dx = x1 - x0
  const dy = y1 - y0
  let t0 = 0
  let t1 = 1
  const edges: [number, number][] = [
    [-dx, x0 - r.left],
    [dx, r.right - x0],
    [-dy, y0 - r.top],
    [dy, r.bottom - y0],
  ]
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false
    } else {
      const t = q / p
      if (p < 0) t0 = Math.max(t0, t)
      else t1 = Math.min(t1, t)
      if (t0 > t1) return false
    }
  }
  return true
}

const placeBoxes = (
  items: { x: number; y: number; w: number; h: number }[],
  options: PlaceOptions
): Placed[] => {
  const { width, height, inset, gap, near } = options
  const dots = options.dots ?? items
  const placed: Rect[] = []
  const result: Placed[] = new Array(items.length)

  // The most crowded go first, while there is still room round them.
  const crowd = items.map(a =>
    items.reduce((n, b) => n + (Math.hypot(a.x - b.x, a.y - b.y) < 60 ? 1 : 0), 0)
  )
  const order = items.map((_, i) => i).sort((a, b) => crowd[b] - crowd[a] || a - b)

  for (const i of order) {
    const item = items[i]
    const { x, y, w, h } = item
    const candidates: (Placed & { rank: number })[] = []
    if (options.centred) {
      candidates.push({ left: x - w / 2, top: y - h / 2, leader: false, rank: 0 })
    }
    RINGS.forEach((ring, r) => {
      const d = near + ring
      DIRECTIONS.forEach(([ux, uy], k) => {
        // The box's nearest edge or corner sits d from the anchor.
        const diagonal = ux !== 0 && uy !== 0 ? 0.75 : 1
        const left = x + ux * d * diagonal - (ux < 0 ? w : ux === 0 ? w / 2 : 0)
        const top = y + uy * d * diagonal - (uy < 0 ? h : uy === 0 ? h / 2 : 0)
        candidates.push({
          left,
          top,
          leader: options.centred ? true : r > 0,
          rank: 1 + r * 40 + k * 2,
        })
      })
    })

    let best = candidates[0]
    let bestCost = Infinity
    for (const c of candidates) {
      const rect = { left: c.left, top: c.top, right: c.left + w, bottom: c.top + h }
      let cost = c.rank
      if (
        rect.left < inset ||
        rect.top < inset ||
        rect.right > width - inset ||
        rect.bottom > height - inset
      ) {
        cost += 1e7
      }
      for (const out of options.keepOut ?? []) cost += area(rect, out, 0) * 1e3
      for (const other of placed) cost += area(rect, other, gap) * 1e3
      // A box must sit nearer its own anchor than any other dot, or it reads
      // as that dot's.
      const own = distanceTo(rect, x, y)
      dots.forEach((dot, j) => {
        if (j === i || (dot.x === x && dot.y === y)) return
        const d = distanceTo(rect, dot.x, dot.y)
        if (d < DOT_R) cost += 5e3
        else if (d < own + 6) cost += 1500
      })
      for (const seg of options.segments ?? []) if (crosses(seg, rect)) cost += 120
      // A leader may not run through a box already placed.
      if (c.leader) {
        const [ex, ey] = nearestOn(rect, x, y)
        const line: Segment = [x, y, ex, ey]
        for (const other of placed) if (crosses(line, other)) cost += 2e3
      }
      if (cost < bestCost) {
        bestCost = cost
        best = c
      }
    }
    placed.push({ left: best.left, top: best.top, right: best.left + w, bottom: best.top + h })
    result[i] = { left: best.left, top: best.top, leader: best.leader }
  }
  return result
}

/** How far a point is from a rectangle, 0 inside it. */
const distanceTo = (r: Rect, x: number, y: number) =>
  Math.hypot(
    Math.max(r.left - x, 0, x - r.right),
    Math.max(r.top - y, 0, y - r.bottom)
  )

/** The point on a rectangle's edge nearest an anchor, for a leader's end. */
const nearestOn = (r: Rect, x: number, y: number): [number, number] => [
  Math.max(r.left, Math.min(r.right, x)),
  Math.max(r.top, Math.min(r.bottom, y)),
]

/** Labels keep this far inside the globe's box. */
const INSET = 8

/**
 * Places every visible city name round its dot. Pins carry their unmoved
 * position in data-x and data-y, which is what this measures against, so it
 * gives the same answer while the camera reframes.
 */
export const placeLabels = (
  container: HTMLElement,
  segments: Segment[],
  keepOut: Rect[]
) => {
  const width = container.offsetWidth
  const height = container.offsetHeight
  if (!width) return

  const pins = Array.from(container.querySelectorAll<HTMLElement>('[data-pin]'))
  const dots = pins.map(pin => ({
    x: Number(pin.dataset.x),
    y: Number(pin.dataset.y),
  }))

  // Names that are hidden (stops off this trip, legs not stepped onto) take no
  // room, so the ones on show get it.
  const shown = pins.flatMap((pin, i) => {
    const label = pin.querySelector<HTMLElement>('[data-pin-label]')
    if (!label) return []
    label.style.transform = ''
    if (pin.hasAttribute('data-off') || pin.hasAttribute('data-dim')) return []
    return [{ pin, label, i }]
  })

  const spots = placeBoxes(
    shown.map(({ label, i }) => ({
      x: dots[i].x,
      y: dots[i].y,
      w: label.offsetWidth,
      h: label.offsetHeight,
    })),
    { width, height, inset: INSET, gap: 6, near: 7, dots, segments, keepOut }
  )

  shown.forEach(({ pin, label, i }, n) => {
    const spot = spots[n]
    const { x, y } = dots[i]
    label.style.transform = `translate(${spot.left - x}px, ${spot.top - y}px)`
    const leader = pin.querySelector<HTMLElement>('[data-pin-leader]')
    if (!leader) return
    if (!spot.leader) {
      leader.style.width = '0'
      return
    }
    const rect = {
      left: spot.left,
      top: spot.top,
      right: spot.left + label.offsetWidth,
      bottom: spot.top + label.offsetHeight,
    }
    const [ex, ey] = nearestOn(rect, x, y)
    const length = Math.hypot(ex - x, ey - y) - DOT_R
    const angle = Math.atan2(ey - y, ex - x)
    leader.style.width = `${Math.max(length - 2, 0)}px`
    leader.style.transform = `rotate(${angle}rad) translateX(${DOT_R}px)`
  })
}
