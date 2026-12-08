import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  geoDistance,
  geoGraticule10,
  geoOrthographic,
  geoPath,
  type GeoPermissibleObjects,
} from 'd3-geo'
import { feature, mesh } from 'topojson-client'
import type { GeometryCollection, Topology } from 'topojson-specification'
import worldTopology from 'world-atlas/countries-110m.json'
import {
  FILL_BOUNDS,
  travelCountries,
  type LonLatBox,
  type TravelCountryType,
} from '../../../assets/data/travel'
import {
  loadCountry,
  loadRegions,
  restrictToBox,
  type RegionLayer,
} from './countryGeometry'
import {
  centreOf,
  frameFor,
  leg,
  placeLabels,
  type Point,
  type Rect,
  type Segment,
} from './detail'
import { US } from './data'
import styles from './Travel.module.scss'
import {
  GLOBE_HANDOFF,
  type SwapEvent,
  globeDrawn,
  takeHandoff,
  whenLanded,
  writeHandoff,
} from '../Home/Hero/globeHandoff'
import {
  frameFor as fastFrame,
  graticule as fastGraticule,
  lines as fastLines,
  packLines,
  packPolygon,
  polygon as fastPolygon,
  tenthsContext,
} from './fastOrtho'

// ---------------------------------------------------------------------------
// World geometry, built once. Every country's outline is one mesh, so the
// whole base map is a single path and a frame of the turn rewrites about 15
// `d` attributes (sphere, graticule, mesh, 12 visited countries), not 177.
// ---------------------------------------------------------------------------

const world = worldTopology as unknown as Topology
const countriesObject = world.objects.countries as GeometryCollection
const BORDERS = mesh(world, countriesObject)

/**
 * The mesh without one country's edges, for while it is open: its own 50m
 * coast replaces them, and the 110m line beside it would draw a second,
 * cruder coast a few pixels off.
 */
const meshCache = new Map<string, GeoJSON.MultiLineString>()
const bordersWithout = (id: string) => {
  let hit = meshCache.get(id)
  if (!hit) {
    hit = mesh(world, countriesObject, (a, b) => String(a.id) !== id && String(b.id) !== id)
    meshCache.set(id, hit)
  }
  return hit
}
const GRATICULE = geoGraticule10()
const SPHERE = { type: 'Sphere' } as const
const worldFeatures = (
  feature(world, countriesObject) as unknown as GeoJSON.FeatureCollection
).features

/**
 * The conterminous US. Visited status in the US is per state, and Alaska and
 * Hawaii are not among the 26, so they stay unlit on the world globe the same
 * way they are unlit when the US is open.
 */
const LOWER_48: LonLatBox = [-125, 24, -66, 50]

type Visited = {
  country: TravelCountryType
  /** 110m, with overseas territories and unvisited US states left out. */
  geometry: GeoJSON.Geometry
  frame: GeoJSON.FeatureCollection
  centre: [number, number]
}

const VISITED: Visited[] = travelCountries.flatMap(country => {
  const match = worldFeatures.find(f => String(f.id) === country.id)
  if (!match) return []
  const box = FILL_BOUNDS[country.id] ?? (country.id === US ? LOWER_48 : undefined)
  const geometry = restrictToBox(match.geometry, box)
  const frame = frameFor(country, geometry)
  return [{ country, geometry, frame, centre: centreOf(frame) }]
})
const byId = new Map(VISITED.map(v => [v.country.id, v]))
/** The world layers' points with their trig done, for fastOrtho.ts. */
const GRATICULE_FAST = fastGraticule(GRATICULE.coordinates)
const VISITED_PACKED = VISITED.map(v => packPolygon(v.geometry))

// ---------------------------------------------------------------------------
// Camera
// ---------------------------------------------------------------------------

/** Where the camera points and how far in it is. k=1 is the whole globe. */
type Cam = { lon: number; lat: number; k: number }
type Settled = Cam & { w: number; h: number }
type Target = { frame: GeoJSON.FeatureCollection; centre: [number, number] }

/**
 * The resting view centres the North Atlantic, so the US and Europe, ten of
 * the twelve countries, are on the near side when the page opens.
 */
const HOME: Cam = { lon: -38, lat: 30, k: 1 }

/** The idle turn, degrees per second: one turn a minute. */
const SPIN = 6
/** Hovering the globe or a row slows the turn to this share, never to a stop. */
const SLOW = 0.2
/**
 * Time constants for easing the turn's speed, in ms: down to SLOW in about
 * 300ms, back up in about 600ms.
 */
const EASE_DOWN = 100
const EASE_UP = 200
/** A hovered country's rise: how far out, and how long in and out, in ms. */
const LIFT = 0.031
const LIFT_IN = 150
const LIFT_OUT = 200
/**
 * The ping while a country or state stays raised: a stroke under its edge
 * widens to PING_PX and fades every PING_MS, so it spreads the same distance
 * all round. It fades in and out over PULSE_FADE ms.
 */
const PULSE_FADE = 200
const PING_PX = 14
const PING_MS = 1600
/** Raised US states drawn at once: the one hovered and any still settling. */
const STATE_POOL = 3
/**
 * Zooming a country view: up to ZOOM_MAX times its fitted frame, and down
 * to ZOOM_MIN of it while a gesture lasts, which then springs back. The
 * wheel eases toward its target with this time constant, in ms.
 */
const ZOOM_MAX = 6
const ZOOM_MIN = 0.7
const WHEEL_EASE = 70
/** The spring back to a country's fitted frame, in ms. */
const SNAP_MS = 500
/** Two taps this close in time and space are a double tap. */
const DOUBLE_TAP_MS = 300
/** How fast the tilt drifts back to HOME.lat while turning, in ms. */
const TILT_EASE = 4000
/** Inertia half-life after a drag, roughly, in ms. */
const GLIDE = 320
/** Latitude clamp for dragging and aiming, so the globe never goes over a pole. */
const MAX_LAT = 70
/**
 * The narrowest view a country opens into, in degrees of arc across the
 * panel. Switzerland, the Bahamas and the DR land with their neighbours in
 * frame rather than as an outline jammed against the edges.
 */
const MIN_ARC = 6
/** Below this many pixels across, a lit country gets a ring so it can be found. */
const SPECK = 12
const RING = 7

/** The globe's radius at k=1, from its box. */
const radiusFor = (w: number, h: number) => (Math.min(w, h) / 2) * 0.84

const projectionAt = (cam: Cam, w: number, h: number) =>
  geoOrthographic()
    .rotate([-cam.lon, -cam.lat])
    .scale(radiusFor(w, h) * cam.k)
    .translate([w / 2, h / 2])
    .clipAngle(90)

/**
 * The locator's corner, which a framed country keeps clear of: its size plus
 * its inset, desktop and stacked.
 */
const reserveFor = (w: number) => (w <= 992 ? 64 + 12 : 96 + 20) + 8

/**
 * Where the camera goes so a frame fills the box above the locator, padding
 * and the arc floor included.
 */
const frameCam = (target: Target, w: number, h: number): Cam => {
  const path = geoPath(
    projectionAt({ lon: target.centre[0], lat: target.centre[1], k: 1 }, w, h)
  )
  const [[x0, y0], [x1, y1]] = path.bounds(target.frame)
  const padding = Math.max(48, Math.min(w, h) * 0.12)
  const reserve = reserveFor(window.innerWidth)
  const fit = Math.min(
    (w - padding * 2) / Math.max(x1 - x0, 1),
    (h - padding * 2 - reserve) / Math.max(y1 - y0, 1)
  )
  // At zoom k the panel's short side spans min(w,h) / (r·k) radians.
  const ceiling = Math.min(w, h) / (radiusFor(w, h) * ((MIN_ARC * Math.PI) / 180))
  const k = Math.min(Math.max(fit, 1.2), ceiling)
  // Aim south only as far as it takes to lift the frame's bottom clear of the
  // locator. A wide frame like the US has room to spare and stays centred.
  const below = ((y1 - y0) * k) / 2
  const lift = Math.max(0, Math.min(reserve / 2, below + padding + reserve - h / 2))
  const shift = ((lift / (radiusFor(w, h) * k)) * 180) / Math.PI
  return { lon: target.centre[0], lat: target.centre[1] - shift, k }
}

/**
 * A country view's main position: the whole country, whichever trip is
 * showing, so a route draws inside the country rather than filling the
 * panel. The visitor zooms in to a route from there.
 */
const targetFor = (country: TravelCountryType): Target | null => {
  const v = byId.get(country.id)
  return v ? { frame: v.frame, centre: v.centre } : null
}

const clampLat = (lat: number) => Math.max(-MAX_LAT, Math.min(MAX_LAT, lat))
const smoothstep = (u: number) => {
  const x = Math.max(0, Math.min(1, u))
  return x * x * (3 - 2 * x)
}
/**
 * The flight's one ease: a cubic that leaves at the speed the globe was
 * already turning (v0, as a share of the whole move per unit time) and lands
 * at rest. With v0 = 0 it is smoothstep; any v0 removes the dead start.
 */
const ease = (t: number, v0: number) => v0 * t + (3 - 2 * v0) * t * t + (v0 - 2) * t * t * t
/** Linear blend of two #rrggbb greys, for the lift's fills. */
const mix = (a: number, b: number, t: number) => {
  const v = Math.round(a + (b - a) * t)
  return `rgb(${v},${v},${v})`
}
const wrap = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180

/** The page's nominal frame for the server render, replaced on mount. */
const SSR_W = 1000
const SSR_H = 1000
const ssrPath = geoPath(projectionAt(HOME, SSR_W, SSR_H))
// The graticule, borders and visited countries are drawn in tenths of a pixel
// under scale(0.1) (see fastOrtho.ts), the first paint included.
const ssrTenths = tenthsContext()
const ssrTenthsPath = geoPath(projectionAt(HOME, SSR_W, SSR_H), ssrTenths)
const ssrTen = (object: GeoPermissibleObjects) => {
  ssrTenthsPath(object)
  return ssrTenths.take()
}
const SSR_D = {
  sphere: ssrPath(SPHERE) ?? '',
  graticule: ssrTen(GRATICULE),
  borders: ssrTen(BORDERS),
  visited: VISITED.map(v => ssrTen(v.geometry)),
}

type Flight = {
  from: Cam
  to: Cam
  /** Longitude to travel, signed: negative is the idle turn's own direction. */
  dLon: number
  start: number
  duration: number
  /** The starting speed, as a share of the move per unit of flight time. */
  v0: number
  /** Where in the flight the zoom starts, 0 to 1. */
  zoomFrom: number
  /** A short glide that starts fast and settles (a snap back, a key press). */
  out: boolean
  done?: () => void
}

type FlyOptions = { duration: number }

type DetailGeo = {
  shapes: Map<string, GeoPermissibleObjects>
  interior: GeoJSON.MultiLineString | null
  exterior: GeoJSON.MultiLineString | null
  places: Map<string, [number, number]>
  /** The drawn route's stops, by name, which its legs run between. */
  stops: string[]
}

type Engine = {
  cam: Cam
  w: number
  h: number
  /** The k the open country is framed at, which is what z counts toward. */
  kOpen: number
  target: Target | null
  flight: Flight | null
  velocity: [number, number]
  /** Reasons the turn is stopped outright, or slowed ('hover'). */
  holds: Set<string>
  /** The turn's speed now, as a share of SPIN, eased toward its target. */
  speed: number
  raf: number
  last: number
  reduced: boolean
  borders: GeoJSON.MultiLineString
  lit: string[]
  /** How far each visited country has risen, 0 to 1, by VISITED index. */
  lift: number[]
  /** How strong each country's pulse is, 0 to 1, and when it started. */
  pulse: number[]
  pulseStart: number[]
  /** The open country, so a new trip keeps the camera instead of reopening. */
  openId: string | null
  /**
   * The camera the detail layer (50m shape, pins, routes) was last laid out
   * for by React. Null until a country's detail is drawn, which is what
   * tells the frame to project the layer at all.
   */
  detailCam: Settled | null
  /**
   * The open country's detail as geography, which the engine projects every
   * frame the camera moves, the same way it draws the world layers.
   */
  detail: DetailGeo | null
  /** The camera and precision the detail layer was last drawn for. */
  detailKey: string
  /** The open country's fitted frame, which a snap back returns to. */
  home: Cam | null
  /** Where the wheel is easing the zoom to, and the point it zooms about. */
  zoom: { k: number; ax: number; ay: number } | null
  /** The visitor moved the camera and it hasn't been redrawn for yet. */
  dirty: boolean
  /** The camera has landed on the open country, so input is live. */
  landed: boolean
  /**
   * What to do once the camera comes to rest on the open country: draw its
   * detail and let the route play. Kept apart from any one flight, so a
   * flight replaced on the way (a snap back, a refit) still lands.
   */
  landing: (() => void) | null
  /** Off screen or in a hidden tab, so the loop stops drawing. */
  hidden: boolean
  /** The open country's states, by id, and which one is hovered. */
  states: Map<string, GeoJSON.Feature>
  activeState: string | null
  stateLift: Map<string, number>
  statePulse: Map<string, number>
  statePulseStart: Map<string, number>
  fly: (to: Cam, done?: () => void, glide?: FlyOptions) => void
  panBy: (dx: number, dy: number) => void
  zoomTo: (k: number, ax: number, ay: number) => void
  zoomAt: (k: number, ax: number, ay: number) => void
  snapHome: () => void
  lost: () => boolean
}

/** A route focus: one stop by index, or every stop at a place. */
export type RouteFocus = { index: number | null; place: string | null }

export type GlobeProps = {
  /** The hovered country, from the globe or its index row. */
  lit: string[]
  onActivate: (id: string | null) => void
  onSelect: (id: string) => void
  onClose: () => void
  open: TravelCountryType | null
  trip: number | null
  focus: RouteFocus | null
  onFocusPlace: (place: string | null) => void
  activeState: string | null
  onStateActivate: (id: string | null) => void
  onFailed: (failed: boolean) => void
}

type Tip = { name: string; sub?: string; x: number; y: number; flip: boolean }
const TOOLTIP_EDGE = 220
/** Past this many pixels a press is a drag, not a click. */
const DRAG_SLOP = 4
const STACKED = '(max-width: 992px)'

const Globe = ({
  lit,
  onActivate,
  onSelect,
  onClose,
  open,
  trip,
  focus,
  onFocusPlace,
  activeState,
  onStateActivate,
  onFailed,
}: GlobeProps) => {
  const boxRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const sphereRef = useRef<SVGPathElement>(null)
  const graticuleRef = useRef<SVGPathElement>(null)
  const parallelsRef = useRef<SVGPathElement>(null)
  const bordersRef = useRef<SVGPathElement>(null)
  const ringRef = useRef<SVGPathElement>(null)
  const visitedRefs = useRef<(SVGPathElement | null)[]>([])
  const liftRefs = useRef<(SVGGElement | null)[]>([])
  const stateLiftRefs = useRef<(SVGGElement | null)[]>([])
  const detailRef = useRef<SVGGElement>(null)
  const pinsRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<Engine | null>(null)
  const drawRef = useRef<() => void>(() => {})
  const kickRef = useRef<() => void>(() => {})
  const callbacks = useRef({ onSelect })
  callbacks.current = { onSelect }

  const [settled, setSettledState] = useState<Settled | null>(null)
  const settledRef = useRef<Settled | null>(null)
  /** Sets the camera the detail is drawn for, skipping a repeat of the last. */
  const setSettledAt = (cam: Cam, w: number, h: number) => {
    const last = settledRef.current
    if (last && last.lon === cam.lon && last.lat === cam.lat && last.k === cam.k && last.w === w && last.h === h) {
      return
    }
    const next = { lon: cam.lon, lat: cam.lat, k: cam.k, w, h }
    settledRef.current = next
    setSettledState(next)
  }
  const clearSettled = () => {
    settledRef.current = null
    setSettledState(null)
  }
  /** The trip the camera has landed on, so the route draws only once it has. */
  const [landed, setLanded] = useState<string | null>(null)
  const [geometry, setGeometry] = useState<GeoJSON.Geometry | null>(null)
  const [regions, setRegions] = useState<RegionLayer | null>(null)
  const [tip, setTip] = useState<Tip | null>(null)
  const [dragging, setDragging] = useState(false)
  /** Whether the globe turns on its own, which is what the play control shows. */
  const [running, setRunning] = useState(false)

  // -------------------------------------------------------------------------
  // The engine: one rAF loop that writes path data straight to the DOM. React
  // renders the paths once and never sees a frame of the turn.
  // -------------------------------------------------------------------------
  useLayoutEffect(() => {
    const box = boxRef.current
    const svg = svgRef.current
    if (!box || !svg) return

    // `?still` keeps the globe from turning on its own, so the repo's
    // ui-check.json can measure hover and click without the map moving under
    // it. Nothing else reads the address here.
    const still = new URLSearchParams(window.location.search).has('still')
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    // Drawing clips to the box plus a gutter, so a zoomed US writes the
    // states on screen instead of all fifty (475k path characters a frame
    // down to about 13k). Framing and lost() measure on an unclipped copy,
    // since a clipped bounds would read as the country fitting.
    const projection = geoOrthographic().clipAngle(90)
    const path = geoPath(projection).digits(2)
    /** The same projection writing tenths, for the layers under scale(0.1). */
    const tenths = tenthsContext()
    const tenthsPath = geoPath(projection, tenths)
    const ten = (object: GeoPermissibleObjects) => {
      tenthsPath(object)
      return tenths.take()
    }
    const measuring = geoOrthographic().clipAngle(90)
    const measure = geoPath(measuring)
    const GUTTER = 16
    /**
     * Resampling for the world layers, in pixels. d3's default is 0.7; at 1
     * the turn costs about a sixth less and no edge moves by a visible amount.
     */
    const WORLD_PRECISION = 1
    projection.precision(WORLD_PRECISION)
    /**
     * The detail layer's: fine at rest, the same as the first draw, and
     * coarser while the camera moves so 50 states still project in a frame.
     */
    const DETAIL_PRECISION = 0.3
    const MOVING_PRECISION = 1

    const engine: Engine = {
      cam: { ...HOME },
      w: SSR_W,
      h: SSR_H,
      kOpen: 1,
      target: null,
      flight: null,
      velocity: [0, 0],
      holds: new Set(),
      speed: 0,
      raf: 0,
      last: 0,
      reduced: motion.matches,
      borders: BORDERS,
      lit: [],
      lift: VISITED.map(() => 0),
      pulse: VISITED.map(() => 0),
      pulseStart: VISITED.map(() => 0),
      openId: null,
      detailCam: null,
      detail: null,
      detailKey: '',
      home: null,
      zoom: null,
      dirty: false,
      landed: false,
      landing: null,
      hidden: false,
      states: new Map(),
      activeState: null,
      stateLift: new Map(),
      statePulse: new Map(),
      statePulseStart: new Map(),
      fly: () => {},
      panBy: () => {},
      zoomTo: () => {},
      zoomAt: () => {},
      snapHome: () => {},
      lost: () => false,
    }
    if (engine.reduced) engine.holds.add('reduced')
    if (still) engine.holds.add('still')
    setRunning(!still && !engine.reduced)
    engineRef.current = engine

    const facingNow = (centre: [number, number]) =>
      geoDistance(centre, [engine.cam.lon, engine.cam.lat]) < Math.PI / 2 - 0.05

    /**
     * Holds that stop the turn outright. Hover only slows it. 'landing' is the
     * view transition in from the home icon (see whenLanded).
     */
    const stopped = () =>
      ['still', 'reduced', 'open', 'drag', 'paused', 'landing'].some(h => engine.holds.has(h))

    /** The country that should be raised: hovered, on the near side, world view. */
    const liftTarget = () => {
      if (engine.holds.has('open') || engine.flight || engine.cam.k > 1.001) return -1
      const id = engine.lit[0]
      const i = id ? VISITED.findIndex(v => v.country.id === id) : -1
      return i >= 0 && facingNow(VISITED[i].centre) ? i : -1
    }

    /**
     * Points the drawing projection at a camera. The viewport clip only goes
     * on once the sphere is bigger than the box: while the whole globe fits
     * it cuts nothing and costs every point a test.
     */
    let clipped = false
    const aim = (cam: Cam) => {
      const { w, h } = engine
      const radius = radiusFor(w, h) * cam.k
      const clip = radius > w / 2 || radius > h / 2
      if (clip !== clipped) {
        clipped = clip
        projection.clipExtent(
          clip
            ? [
                [-GUTTER, -GUTTER],
                [w + GUTTER, h + GUTTER],
              ]
            : null
        )
      }
      return projection
        .rotate([-cam.lon, -cam.lat])
        .scale(radius)
        .translate([w / 2, h / 2])
    }
    /** The same for the unclipped one that measures. */
    const aimMeasure = (cam: Cam) =>
      measuring
        .rotate([-cam.lon, -cam.lat])
        .scale(radiusFor(engine.w, engine.h) * cam.k)
        .translate([engine.w / 2, engine.h / 2])

    // What each layer was last drawn for, so a frame only writes what changed.
    // A settled ping, for one, moves nothing but its own stroke.
    /** Bumped whenever the world layers are redrawn for a new camera. */
    let worldKey = 0
    const worldCam = { lon: NaN, lat: NaN, k: NaN, w: 0, h: 0 }
    /** Each visited country's last path data, so an unchanged one isn't set. */
    const visitedD: string[] = []
    /** The graticule's parallels, which only a tilt or a resize changes. */
    let parallelsKey = ''
    let worldBorders: GeoJSON.MultiLineString | null = null
    let sphereKey = ''
    let ringKey = ''
    let zShown = ''
    let statesUp: string | null = null
    const raisedFor = new WeakMap<SVGGElement, string>()

    /** The state that should be raised: hovered, in a landed US view. */
    const stateTarget = () =>
      engine.holds.has('open') && engine.landed && !engine.flight ? engine.activeState : null

    /**
     * Draws one raised shape into its group (shadow, ping, top face): the
     * same shape from a slightly bigger globe, so it moves out along the
     * radius, most near the edge, with its shadow left on the surface down
     * and right of a light at the upper left. `a` is how far up it is, `p`
     * the ping's strength and `t` the ms since the ping started.
     */
    const drawRaised = (
      g: SVGGElement,
      shape: GeoPermissibleObjects,
      shapeKey: string,
      a: number,
      p: number,
      t: number
    ) => {
      const [shadow, ping, top] = Array.from(g.children) as SVGPathElement[]
      // The shape only changes with the camera or the rise; at rest only the
      // ping's stroke moves.
      const key = `${worldKey}|${shapeKey}|${a.toFixed(4)}`
      if (raisedFor.get(g) !== key) {
        raisedFor.set(g, key)
        const radius = projection.scale()
        shadow.setAttribute('d', path(shape) ?? '')
        shadow.setAttribute('transform', `translate(${(2.5 * a).toFixed(2)},${(3.5 * a).toFixed(2)})`)
        shadow.style.opacity = (0.5 * a).toFixed(3)
        projection.scale(radius * (1 + LIFT * a))
        const raised = path(shape) ?? ''
        projection.scale(radius)
        top.setAttribute('d', raised)
        top.style.fill = mix(0xb3, 0xff, a)
        ping.setAttribute('d', raised)
      }
      if (p > 0) {
        // The top face hides the stroke's inner half, so what shows spreads
        // out evenly all round.
        const u = (t % PING_MS) / PING_MS
        ping.style.strokeWidth = (1 + (PING_PX - 1) * (1 - (1 - u) ** 2)).toFixed(2)
        ping.style.opacity = (p * 0.6 * (1 - u)).toFixed(3)
      } else if (ping.style.opacity !== '0') {
        ping.style.opacity = '0'
      }
    }

    /** Projects the detail layer: shapes, borders, route legs and pins. */
    const drawDetail = (geo: DetailGeo, precision: number) => {
      const root = detailRef.current
      if (!root) return
      projection.precision(precision)
      root.querySelectorAll<SVGPathElement>('[data-shape]').forEach(el => {
        const shape = geo.shapes.get(el.dataset.shape ?? '')
        if (shape) el.setAttribute('d', path(shape) ?? '')
      })
      root.querySelectorAll<SVGPathElement>('[data-border]').forEach(el => {
        const line = el.dataset.border === 'interior' ? geo.interior : geo.exterior
        if (line) el.setAttribute('d', path(line) ?? '')
      })
      const points = new Map<string, Point | null>()
      const point = (name: string | undefined) => {
        if (!name) return null
        if (!points.has(name)) {
          const at = geo.places.get(name)
          const p = at ? projection(at) : null
          points.set(name, p ? [p[0], p[1]] : null)
        }
        return points.get(name) ?? null
      }
      root.querySelectorAll<SVGGElement>('[data-leg]').forEach(g => {
        const to = Number(g.dataset.leg)
        const a = point(geo.stops[to - 1])
        const b = point(geo.stops[to])
        const drawn = a && b ? leg(a, b) : null
        const [shaft, head] = Array.from(g.children)
        shaft?.setAttribute('d', drawn?.shaft ?? '')
        head?.setAttribute('d', drawn?.head ?? '')
      })
      pinsRef.current?.querySelectorAll<HTMLElement>('[data-pin]').forEach(pin => {
        const p = point(pin.dataset.name)
        pin.style.visibility = p ? '' : 'hidden'
        if (!p) return
        pin.style.transform = `translate(${p[0]}px,${p[1]}px)`
      })
      projection.precision(WORLD_PRECISION)
    }

    const draw = () => {
      if (engine.hidden) return
      const { cam, w, h } = engine
      aim(cam)
      const moved =
        cam.lon !== worldCam.lon ||
        cam.lat !== worldCam.lat ||
        cam.k !== worldCam.k ||
        w !== worldCam.w ||
        h !== worldCam.h
      if (moved || engine.borders !== worldBorders) {
        worldKey++
        Object.assign(worldCam, { lon: cam.lon, lat: cam.lat, k: cam.k, w, h })
        worldBorders = engine.borders
        // The sphere is a circle round the middle, so only size and zoom
        // change it.
        const sk = `${w}|${h}|${cam.k}`
        if (sk !== sphereKey) {
          sphereKey = sk
          sphereRef.current?.setAttribute('d', path(SPHERE) ?? '')
        }
        const setVisited = (i: number, d: string) => {
          if (visitedD[i] === d) return
          visitedD[i] = d
          visitedRefs.current[i]?.setAttribute('d', d)
        }
        if (clipped) {
          if (parallelsKey) {
            parallelsKey = ''
            parallelsRef.current?.setAttribute('d', '')
          }
          graticuleRef.current?.setAttribute('d', ten(GRATICULE))
          bordersRef.current?.setAttribute('d', ten(engine.borders))
          VISITED.forEach((v, i) => setVisited(i, ten(v.geometry)))
        } else {
          // The whole globe fits, as it does all through the turn: the fast
          // path draws the same lines for a fraction of d3's cost. A country
          // crossing the horizon still goes to d3, which joins its edge
          // along the limb.
          const [tx, ty] = projection.translate()
          const f = fastFrame(cam.lon, cam.lat, projection.scale(), tx, ty)
          const pk = `${cam.lat}|${f.r}|${tx}|${ty}`
          if (pk !== parallelsKey) {
            parallelsKey = pk
            parallelsRef.current?.setAttribute('d', fastLines(GRATICULE_FAST.parallels, f))
          }
          graticuleRef.current?.setAttribute('d', fastLines(GRATICULE_FAST.meridians, f))
          bordersRef.current?.setAttribute('d', fastLines(packLines(engine.borders), f))
          VISITED.forEach((v, i) => {
            const packed = VISITED_PACKED[i]
            setVisited(i, (packed && fastPolygon(packed, f)) ?? ten(v.geometry))
          })
        }
      }
      const dc = engine.detailCam
      const z = dc
        ? 1
        : engine.kOpen > 1
          ? Math.max(0, Math.min(1, Math.log(cam.k) / Math.log(engine.kOpen)))
          : 0
      const zText = z.toFixed(3)
      if (zText !== zShown) {
        zShown = zText
        svg.style.setProperty('--z', zText)
      }

      // A hovered country rises off the surface and pings while it stays up.
      const now = performance.now()
      VISITED.forEach((v, i) => {
        const g = liftRefs.current[i]
        if (!g) return
        const raw = engine.lift[i]
        const base = visitedRefs.current[i]
        if (raw <= 0) {
          if (g.style.display !== 'none') {
            g.style.display = 'none'
            base?.removeAttribute('data-lifted')
          }
          return
        }
        g.style.display = ''
        base?.setAttribute('data-lifted', '')
        drawRaised(
          g,
          v.geometry,
          v.country.id,
          smoothstep(raw),
          smoothstep(engine.pulse[i]),
          Math.max(0, now - engine.pulseStart[i])
        )
      })

      // A hovered US state rises the same way, drawn from the camera as it
      // is now rather than moved with the detail layer, so it stays exact
      // while the view pans and zooms.
      const raisedStates = [...engine.stateLift].filter(([, amount]) => amount > 0)
      stateLiftRefs.current.forEach((g, slot) => {
        if (!g) return
        const entry = raisedStates[slot]
        const shape = entry && engine.states.get(entry[0])
        if (!entry || !shape) {
          if (g.style.display !== 'none') g.style.display = 'none'
          return
        }
        g.style.display = ''
        const [key, amount] = entry
        drawRaised(
          g,
          shape,
          key,
          smoothstep(amount),
          smoothstep(engine.statePulse.get(key) ?? 0),
          Math.max(0, now - (engine.statePulseStart.get(key) ?? now))
        )
      })
      const up = raisedStates.map(([key]) => key).join()
      const root = detailRef.current
      const rootKey = `${up}|${root ? engine.detailKey !== '' : ''}`
      if (rootKey !== statesUp) {
        statesUp = rootKey
        root?.querySelectorAll<SVGPathElement>('[data-state]').forEach(el => {
          const lifted = (engine.stateLift.get(el.dataset.state ?? '') ?? 0) > 0
          if (lifted !== el.hasAttribute('data-lifted')) el.toggleAttribute('data-lifted', lifted)
        })
      }

      // The detail layer is projected afresh whenever the camera has moved,
      // so it stays on the world layer's coasts through a pan, a zoom or a
      // snap back, and at rest it matches the first draw exactly.
      if (dc && engine.detail) {
        // Mid-zoom the names would sit where they were placed for another
        // scale, so they step aside until the view settles.
        const zooming = Math.abs(Math.log(cam.k / dc.k)) > 0.01
        if (zooming !== box.hasAttribute('data-zooming')) box.toggleAttribute('data-zooming', zooming)
        const moving =
          engine.flight !== null ||
          engine.zoom !== null ||
          engine.holds.has('drag') ||
          Math.hypot(...engine.velocity) > 0.0005
        const precision = moving ? MOVING_PRECISION : DETAIL_PRECISION
        const key = `${cam.lon}|${cam.lat}|${cam.k}|${w}|${h}|${precision}`
        if (key !== engine.detailKey) {
          engine.detailKey = key
          drawDetail(engine.detail, precision)
        }
      }

      // A lit country too small to see gets a hairline ring round it.
      const rk = `${worldKey}|${engine.lit.join()}|${z < 0.02}`
      if (rk === ringKey) return
      ringKey = rk
      let rings = ''
      if (z < 0.02) {
        for (const id of engine.lit) {
          const v = byId.get(id)
          if (!v || !facingNow(v.centre)) continue
          const [[x0], [x1]] = path.bounds(v.geometry)
          if (x1 - x0 >= SPECK) continue
          const p = projection(v.centre)
          if (!p) continue
          const [x, y] = p
          rings += `M${x + RING},${y}A${RING},${RING} 0 1,1 ${x - RING},${y}A${RING},${RING} 0 1,1 ${x + RING},${y}`
        }
      }
      ringRef.current?.setAttribute('d', rings)
    }

    const kick = () => {
      if (engine.raf) return
      engine.last = performance.now()
      engine.raf = requestAnimationFrame(tick)
    }

    /**
     * Out of the world view, the camera turns sideways the shorter way, with
     * latitude easing alongside and the zoom in the last 40%. Within a
     * country, or on the way back out, it zooms the whole time.
     */
    const fly = (to: Cam, done?: () => void, glide?: FlyOptions) => {
      const from = { ...engine.cam }
      engine.velocity = [0, 0]
      engine.zoom = null
      if (engine.reduced) {
        Object.assign(engine.cam, to)
        engine.flight = null
        draw()
        done?.()
        // The tick is what lands an open country.
        kick()
        return
      }
      if (glide) {
        engine.flight = {
          from,
          to,
          dLon: wrap(to.lon - from.lon),
          start: performance.now(),
          duration: glide.duration,
          v0: 0,
          zoomFrom: 0,
          out: true,
          done,
        }
        kick()
        return
      }
      const fromWorld = from.k < 1.05 && to.k > from.k
      // Sideways only, the shorter way round, forward or back. Latitude eases
      // alongside, so the path never crosses a pole.
      const dLon = wrap(to.lon - from.lon)
      const dLat = to.lat - from.lat
      const angle = Math.hypot(dLon, dLat)
      const span = Math.abs(Math.log(to.k) - Math.log(from.k))
      const duration = Math.min(2200, Math.max(1000, 900 + angle * 7, 700 + span * 260))
      // Leave at the speed it was turning, so the flight reads as the turn
      // speeding up rather than a new motion starting from rest.
      const turning = (SPIN * engine.speed * duration) / 1000
      const v0 = fromWorld && dLon < 0 ? Math.min(1, turning / Math.max(1, -dLon)) : 0
      engine.speed = 0
      engine.flight = {
        from,
        to,
        dLon,
        start: performance.now(),
        duration,
        v0,
        zoomFrom: fromWorld ? 0.6 : 0,
        out: false,
        done,
      }
      kick()
    }
    engine.fly = fly

    // -----------------------------------------------------------------------
    // Panning and zooming an open country.
    // -----------------------------------------------------------------------

    /** Moves the view by a screen distance: the globe turns under the pointer. */
    const panBy = (dx: number, dy: number) => {
      const { cam } = engine
      const perPx = 180 / Math.PI / (radiusFor(engine.w, engine.h) * cam.k)
      const shrink = Math.max(0.3, Math.cos((cam.lat * Math.PI) / 180))
      cam.lon = wrap(cam.lon - (dx * perPx) / shrink)
      cam.lat = clampLat(cam.lat + dy * perPx)
      engine.dirty = true
    }
    engine.panBy = panBy

    const zoomLimits = (k: number) => {
      const home = engine.home
      return home ? Math.min(home.k * ZOOM_MAX, Math.max(home.k * ZOOM_MIN, k)) : k
    }

    /** Sets the zoom at once, keeping the place under (ax, ay) where it is. */
    const zoomAt = (k: number, ax: number, ay: number) => {
      const place = aim(engine.cam).invert?.([ax, ay])
      engine.cam.k = zoomLimits(k)
      engine.dirty = true
      if (!place) return
      // Twice, since a pan near the edge of a sphere is not quite linear.
      for (let i = 0; i < 2; i++) {
        const at = aim(engine.cam)(place)
        if (at) panBy(ax - at[0], ay - at[1])
      }
    }
    engine.zoomAt = zoomAt

    /** Eases the zoom toward k about (ax, ay), as the wheel does. */
    engine.zoomTo = (k: number, ax: number, ay: number) => {
      if (engine.reduced) {
        zoomAt(k, ax, ay)
        draw()
        kick()
        return
      }
      engine.flight = null
      engine.velocity = [0, 0]
      engine.zoom = { k: zoomLimits(k), ax, ay }
      kick()
    }

    /** Back to the fitted frame, then redrawn for it. */
    const snapHome = () => {
      const home = engine.home
      if (!home) return
      engine.dirty = false
      fly(home, () => setSettledAt(engine.cam, engine.w, engine.h), { duration: SNAP_MS })
    }
    engine.snapHome = snapHome

    /**
     * Whether a moved view has lost its country: zoomed out past the fit,
     * under 40% of what could show still showing, or, near the fitted zoom,
     * the frame's middle out of the box's middle half. Zoomed further in,
     * looking at one end of the country is the point, so only the first two
     * apply.
     */
    const lost = () => {
      const { home, target, cam, w, h } = engine
      if (!home || !target) return false
      if (cam.k < home.k * 0.98) return true
      aimMeasure(cam)
      const [[x0, y0], [x1, y1]] = measure.bounds(target.frame)
      const off = Math.max(
        Math.abs((x0 + x1) / 2 - w / 2) / (w / 4),
        Math.abs((y0 + y1) / 2 - h / 2) / (h / 4)
      )
      if (cam.k < home.k * 1.15 && off > 1) return true
      const seen =
        Math.max(0, Math.min(x1, w) - Math.max(x0, 0)) *
        Math.max(0, Math.min(y1, h) - Math.max(y0, 0))
      const could = Math.min((x1 - x0) * (y1 - y0), w * h)
      return could > 0 && seen / could < 0.4
    }
    engine.lost = lost

    /** The visitor has let go and everything has stopped: keep or snap back. */
    const settle = () => {
      if (lost()) snapHome()
      else setSettledAt(engine.cam, engine.w, engine.h)
    }

    function tick(now: number) {
      if (engine.hidden) {
        engine.raf = 0
        return
      }
      const dt = Math.min(now - engine.last, 64)
      engine.last = now
      const { cam } = engine

      if (engine.flight) {
        const f = engine.flight
        const t = Math.min(1, (now - f.start) / f.duration)
        const e = f.out ? 1 - (1 - t) ** 3 : ease(t, f.v0)
        const zoom = f.out ? e : smoothstep((t - f.zoomFrom) / (1 - f.zoomFrom))
        cam.lon = f.from.lon + f.dLon * e
        cam.lat = f.from.lat + (f.to.lat - f.from.lat) * e
        cam.k = Math.exp(Math.log(f.from.k) + (Math.log(f.to.k) - Math.log(f.from.k)) * zoom)
        if (t >= 1) {
          Object.assign(cam, f.to)
          engine.flight = null
          f.done?.()
        }
      } else if (engine.zoom) {
        const z = engine.zoom
        const k = engine.cam.k + (z.k - engine.cam.k) * (1 - Math.exp(-dt / WHEEL_EASE))
        if (Math.abs(Math.log(z.k / k)) < 0.002) {
          zoomAt(z.k, z.ax, z.ay)
          engine.zoom = null
        } else {
          zoomAt(k, z.ax, z.ay)
        }
      } else if (Math.hypot(...engine.velocity) > 0.0005) {
        cam.lon += engine.velocity[0] * dt
        cam.lat = clampLat(cam.lat + engine.velocity[1] * dt)
        const decay = Math.exp(-dt / GLIDE)
        engine.velocity = [engine.velocity[0] * decay, engine.velocity[1] * decay]
      } else {
        // One steady speed everywhere. Hover eases it down to SLOW and away
        // eases it back; only a pause, a drag or an open country stop it.
        const goal = stopped() ? 0 : engine.holds.has('hover') || engine.lit.length ? SLOW : 1
        const tau = goal < engine.speed ? EASE_DOWN : EASE_UP
        engine.speed += (goal - engine.speed) * (1 - Math.exp(-dt / tau))
        if (Math.abs(goal - engine.speed) < 0.002) engine.speed = goal
        if (engine.speed > 0) {
          cam.lon -= (SPIN * engine.speed * dt) / 1000
          cam.lat += (HOME.lat - cam.lat) * (1 - Math.exp(-dt / TILT_EASE))
        }
      }
      cam.lon = wrap(cam.lon)

      // Raise the hovered country and let any other settle back.
      const want = liftTarget()
      let lifting = false
      engine.lift.forEach((amount, i) => {
        const goal = i === want ? 1 : 0
        if (amount !== goal) {
          const step = engine.reduced ? 1 : dt / (goal > amount ? LIFT_IN : LIFT_OUT)
          engine.lift[i] = goal > amount ? Math.min(1, amount + step) : Math.max(0, amount - step)
          lifting = true
        }
        // The pulse starts once the rise has settled and fades when it drops.
        // Reduced motion keeps the rise and skips the pulse.
        const strength = engine.pulse[i]
        const wantPulse = goal === 1 && engine.lift[i] === 1 && !engine.reduced ? 1 : 0
        if (strength === 0 && wantPulse) engine.pulseStart[i] = now
        if (strength !== wantPulse) {
          const step = dt / PULSE_FADE
          engine.pulse[i] = wantPulse ? Math.min(1, strength + step) : Math.max(0, strength - step)
        }
        if (engine.pulse[i] > 0) lifting = true
      })

      // The same for the hovered state, and the ping that follows.
      const wantState = stateTarget()
      if (wantState && !engine.stateLift.has(wantState)) engine.stateLift.set(wantState, 0)
      engine.stateLift.forEach((amount, key) => {
        const goal = key === wantState ? 1 : 0
        let next = amount
        if (amount !== goal) {
          const step = engine.reduced ? 1 : dt / (goal > amount ? LIFT_IN : LIFT_OUT)
          next = goal > amount ? Math.min(1, amount + step) : Math.max(0, amount - step)
          engine.stateLift.set(key, next)
          lifting = true
        }
        const strength = engine.statePulse.get(key) ?? 0
        const wantPulse = goal === 1 && next === 1 && !engine.reduced ? 1 : 0
        if (strength === 0 && wantPulse) engine.statePulseStart.set(key, now)
        if (strength !== wantPulse) {
          const step = dt / PULSE_FADE
          engine.statePulse.set(
            key,
            wantPulse ? Math.min(1, strength + step) : Math.max(0, strength - step)
          )
        }
        if ((engine.statePulse.get(key) ?? 0) > 0) lifting = true
        if (next === 0 && goal === 0 && !(engine.statePulse.get(key) ?? 0)) {
          engine.stateLift.delete(key)
          engine.statePulse.delete(key)
        }
      })

      draw()

      // Once a pan, glide or zoom has fully stopped, keep the view or snap.
      const resting =
        !engine.flight &&
        !engine.zoom &&
        !engine.holds.has('drag') &&
        Math.hypot(...engine.velocity) <= 0.0005
      if (engine.landing && resting && engine.holds.has('open')) {
        const land = engine.landing
        engine.landing = null
        engine.dirty = false
        land()
      } else if (engine.dirty && resting && engine.holds.has('open')) {
        engine.dirty = false
        settle()
      }

      const more =
        engine.flight !== null ||
        engine.zoom !== null ||
        engine.landing !== null ||
        Math.hypot(...engine.velocity) > 0.0005 ||
        engine.speed > 0 ||
        !stopped() ||
        lifting
      engine.raf = more ? requestAnimationFrame(tick) : 0
    }

    drawRef.current = draw
    // TEMPORARY, for the frame log (Home/Hero/globeHandoff.ts): remove before merging.
    ;(window as Window & { __globeLon?: () => number }).__globeLon = () => engine.cam.lon
    kickRef.current = kick

    const resize = () => {
      const w = box.clientWidth
      const h = box.clientHeight
      if (!w || !h) return
      engine.w = w
      engine.h = h
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
      // The box changed, so the next aim sets a clip for its new size.
      clipped = false
      projection.clipExtent(null)
      if (engine.target && engine.home && engine.holds.has('open')) {
        const cam = frameCam(engine.target, w, h)
        const was = engine.home
        engine.kOpen = cam.k
        engine.home = cam
        const f = engine.flight
        if (f) {
          // Mid-flight, a flight to the old fit lands on the new one instead,
          // so the country never arrives framed for a viewport that's gone.
          if (f.to === was) {
            f.to = cam
            f.dLon = wrap(cam.lon - f.from.lon)
          }
        } else {
          engine.zoom = null
          engine.dirty = false
          Object.assign(engine.cam, cam)
          if (!engine.landing) setSettledAt(engine.cam, w, h)
        }
      }
      draw()
    }

    // Reduced motion can be switched on mid-visit: stop the turn and land any
    // flight where it was going.
    const onMotion = (e: MediaQueryListEvent) => {
      engine.reduced = e.matches
      if (e.matches) {
        engine.holds.add('reduced')
        engine.velocity = [0, 0]
        engine.speed = 0
        setRunning(false)
        const f = engine.flight
        if (f) {
          Object.assign(engine.cam, f.to)
          engine.flight = null
          f.done?.()
        }
        draw()
      } else {
        engine.holds.delete('reduced')
        if (!engine.holds.has('paused') && !engine.holds.has('still')) setRunning(true)
        kick()
      }
    }
    motion.addEventListener('change', onMotion)

    // The view transition with the home page's globe icon (see
    // Home/Hero/globeHandoff.ts). Only the world view takes part: a zoomed
    // country has no globe to shrink, so it leaves with a plain navigation.
    const inWorld = () =>
      !engine.holds.has('open') && !engine.flight && engine.cam.k < 1.001
    let unland = () => {}
    /**
     * Takes the icon's rotation and holds it there until the transition has
     * landed, then eases up to speed, or stays put while paused. A flight
     * back out to the world is finished first. Returns false when the globe
     * can't take the rotation (a country is open, or the value is junk), so
     * the caller can skip the transition rather than let it open on one
     * rotation and jump to another.
     */
    const adopt = (lon: number) => {
      if (!Number.isFinite(lon)) return false
      const f = engine.flight
      if (f && !engine.holds.has('open')) {
        Object.assign(engine.cam, f.to)
        engine.flight = null
        f.done?.()
      }
      if (!inWorld()) return false
      engine.velocity = [0, 0]
      engine.cam.lon = wrap(lon)
      engine.cam.lat = HOME.lat
      // Still for the length of the transition: the icon's snapshot is frozen,
      // and a turning globe would also redraw the whole SVG every frame.
      engine.holds.add('landing')
      engine.speed = 0
      unland()
      unland = whenLanded(() => {
        engine.holds.delete('landing')
        kick()
      })
      return true
    }
    // For checking the hand-off from outside: the rotation the globe took.
    const mark = () => box.setAttribute('data-start-lon', engine.cam.lon.toFixed(2))

    const arrival = takeHandoff()
    if (arrival) adopt(arrival.lon)

    // Restored from the back-forward cache, the island doesn't mount again.
    // The page's inline script hands over inside its own `pagereveal`
    // listener; ours runs after it in the same event, which is where a
    // refused rotation skips the transition.
    let refused = false
    const onHandoff = () => {
      const h = takeHandoff()
      if (!h) return
      refused = !adopt(h.lon)
      draw()
      kick()
      mark()
      globeDrawn()
    }
    window.addEventListener(GLOBE_HANDOFF, onHandoff)
    const onReveal = (e: Event) => {
      if (!refused) return
      refused = false
      ;(e as Event & { viewTransition?: { skipTransition: () => void } | null }).viewTransition?.skipTransition()
    }
    window.addEventListener('pagereveal', onReveal)

    // Nothing to draw off screen or in a hidden tab. Coming back, kick()
    // restarts the frame clock, so the turn doesn't leap by the time away.
    const suspend = (hidden: boolean) => {
      if (hidden === engine.hidden) return
      engine.hidden = hidden
      if (hidden) {
        cancelAnimationFrame(engine.raf)
        engine.raf = 0
      } else {
        draw()
        kick()
      }
    }
    let offScreen = false
    const visibility = () => suspend(offScreen || document.hidden)
    const io = new IntersectionObserver(([entry]) => {
      offScreen = !entry.isIntersecting
      visibility()
    })
    io.observe(box)
    document.addEventListener('visibilitychange', visibility)

    const onSwap = (e: Event) => {
      const { viewTransition: vt, activation } = e as SwapEvent
      if (!vt) return
      const url = activation?.entry?.url
      const toHome = !url || new URL(url).pathname === '/'
      const r = box.getBoundingClientRect()
      const onScreen = r.bottom > 0 && r.top < window.innerHeight
      if (toHome && inWorld() && onScreen) writeHandoff('home', engine.cam.lon)
      else vt.skipTransition()
    }
    window.addEventListener('pageswap', onSwap)

    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(box)
    kick()
    // resize() drew synchronously, before the browser paints, so the held
    // transition can go.
    if (arrival) {
      mark()
      globeDrawn()
    }

    return () => {
      unland()
      observer.disconnect()
      io.disconnect()
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagereveal', onReveal)
      motion.removeEventListener('change', onMotion)
      window.removeEventListener(GLOBE_HANDOFF, onHandoff)
      window.removeEventListener('pageswap', onSwap)
      cancelAnimationFrame(engine.raf)
      engineRef.current = null
    }
  }, [])

  // The hovered country, handed to the engine.
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.lit = lit
    drawRef.current()
    kickRef.current()
  }, [lit])

  // A press, pinch or wheel in progress, dropped when the view changes under
  // it, so a drag that was panning one trip doesn't carry on into the next.
  const cancelGestures = () => {
    const engine = engineRef.current
    pressRef.current = null
    pinchRef.current = null
    pointersRef.current.clear()
    setDragging(false)
    if (!engine) return
    engine.holds.delete('drag')
    engine.zoom = null
    engine.velocity = [0, 0]
  }

  // Open, close, country to country, and trip to trip.
  const openId = open?.id ?? null
  const frameKey = open ? `${open.id}|${trip}` : null
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    cancelGestures()

    if (open) {
      const target = targetFor(open)
      if (!target) return
      setLanded(null)
      // Landing is the engine's to call once the camera is at rest on the
      // country, whichever flight got it there.
      engine.landing = () => {
        setSettledAt(engine.cam, engine.w, engine.h)
        setLanded(frameKey)
      }
      // A new trip in the same country keeps the camera where it is and only
      // changes the route. Zoomed or panned away, it glides back to the
      // whole country first.
      if (engine.openId === open.id && engine.holds.has('open') && engine.home) {
        const home = engine.home
        const { cam } = engine
        const away =
          Math.abs(wrap(cam.lon - home.lon)) > 0.01 ||
          Math.abs(cam.lat - home.lat) > 0.01 ||
          Math.abs(Math.log(cam.k / home.k)) > 0.001
        // Still flying in or gliding home, the flight already ends there.
        if (away && !(engine.flight && engine.flight.to === home)) {
          engine.dirty = false
          engine.fly(home, undefined, { duration: SNAP_MS })
        }
        kickRef.current()
        return
      }
      engine.openId = open.id
      engine.holds.add('open')
      engine.speed = 0
      engine.borders = bordersWithout(open.id)
      engine.target = target
      // A new country starts from its coarse shape.
      engine.detailCam = null
      clearSettled()
      const cam = frameCam(target, engine.w, engine.h)
      engine.kOpen = cam.k
      engine.home = cam
      engine.dirty = false
      engine.fly(cam)
      return
    }

    engine.openId = null
    engine.home = null
    engine.landing = null
    engine.dirty = false
    setLanded(null)
    if (!engine.holds.has('open')) return
    engine.detailCam = null
    clearSettled()
    engine.target = null
    // Pull straight back out over the same spot, then let the turn pick up
    // from there: the country you just left is the one facing you.
    engine.fly({ lon: engine.cam.lon, lat: clampLat(engine.cam.lat), k: 1 }, () => {
      engine.holds.delete('open')
      engine.kOpen = 1
      engine.borders = BORDERS
      drawRef.current()
      kickRef.current()
    })
    // `open` is read through openId; a new trip only swaps the route.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, frameKey])

  const togglePlay = () => {
    const engine = engineRef.current
    if (!engine) return
    if (running) {
      engine.holds.add('paused')
      engine.speed = 0
      setRunning(false)
      return
    }
    engine.holds.delete('paused')
    engine.holds.delete('still')
    engine.velocity = [0, 0]
    setRunning(true)
    kickRef.current()
  }

  // -------------------------------------------------------------------------
  // Dragging and hovering.
  // -------------------------------------------------------------------------
  const pressRef = useRef<{
    x: number
    y: number
    id: string | null
    moved: boolean
    samples: { t: number; lon: number; lat: number }[]
  } | null>(null)
  /** Every pointer down on the map, for a two-finger pinch in a country. */
  const pointersRef = useRef(new Map<number, { x: number; y: number }>())
  const pinchRef = useRef<{ dist: number; x: number; y: number } | null>(null)
  const lastTapRef = useRef<{ t: number; x: number; y: number } | null>(null)

  /** A client point in the map box's own pixels. */
  const local = (clientX: number, clientY: number): [number, number] => {
    const r = svgRef.current?.getBoundingClientRect()
    return r ? [clientX - r.left, clientY - r.top] : [clientX, clientY]
  }
  /** Whether the open country takes pan and zoom right now. */
  const canMove = () => {
    const engine = engineRef.current
    return Boolean(engine?.holds.has('open') && engine.landed && !(engine.flight && !engine.flight.out))
  }
  const pinchOf = () => {
    const [a, b] = [...pointersRef.current.values()]
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  }

  /** Whether a client point is on the sphere, not the black margin around it. */
  const onSphere = (clientX: number, clientY: number) => {
    const engine = engineRef.current
    const svg = svgRef.current
    if (!engine || !svg) return false
    const r = svg.getBoundingClientRect()
    const radius = radiusFor(engine.w, engine.h) * engine.cam.k
    return (
      Math.hypot(clientX - r.left - engine.w / 2, clientY - r.top - engine.h / 2) <= radius
    )
  }

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const engine = engineRef.current
    if (!engine) return
    const target = e.target as Element
    // The locator and the play control keep their own clicks.
    if (target.closest('button, a')) return
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (engine.holds.has('open')) {
      if (!canMove()) return
      e.currentTarget.setPointerCapture(e.pointerId)
      engine.flight = null
      engine.zoom = null
      engine.velocity = [0, 0]
      engine.holds.add('drag')
      if (pointersRef.current.size === 2) {
        pinchRef.current = pinchOf()
        if (pressRef.current) pressRef.current.moved = true
        return
      }
    }
    pressRef.current = {
      x: e.clientX,
      y: e.clientY,
      id: target.getAttribute('data-country'),
      moved: false,
      samples: [],
    }
    if (engine.holds.has('open')) return
    engine.flight = null
    engine.velocity = [0, 0]
    engine.holds.add('drag')
    engine.speed = 0
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const engine = engineRef.current
    if (!engine) return
    // Only the sphere slows the turn; the black margin around it doesn't.
    if (e.pointerType === 'mouse' && !pressRef.current) {
      const inside = onSphere(e.clientX, e.clientY)
      if (inside && !engine.holds.has('hover')) {
        engine.holds.add('hover')
        kickRef.current()
      } else if (!inside && engine.holds.delete('hover')) {
        kickRef.current()
      }
    }
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    }
    // Two fingers in a country: zoom about their middle and pan with it.
    const pinch = pinchRef.current
    if (pinch && pointersRef.current.size >= 2) {
      const next = pinchOf()
      const [ax, ay] = local(next.x, next.y)
      engine.zoomAt(engine.cam.k * (next.dist / Math.max(pinch.dist, 1)), ax, ay)
      engine.panBy(next.x - pinch.x, next.y - pinch.y)
      pinchRef.current = next
      // The camera moves now; the frame draws it, at most once per frame.
      kickRef.current()
      return
    }
    const press = pressRef.current
    if (!press || !engine.holds.has('drag')) return
    const dx = e.clientX - press.x
    const dy = e.clientY - press.y
    if (!press.moved && Math.hypot(dx, dy) < DRAG_SLOP) return
    if (!press.moved) {
      press.moved = true
      setDragging(true)
      setTip(null)
    }
    if (engine.holds.has('open')) {
      engine.panBy(e.clientX - press.x, e.clientY - press.y)
    } else {
      const perPx = 180 / Math.PI / (radiusFor(engine.w, engine.h) * engine.cam.k)
      engine.cam.lon -= (e.clientX - press.x) * perPx
      engine.cam.lat = clampLat(engine.cam.lat + (e.clientY - press.y) * perPx)
    }
    press.x = e.clientX
    press.y = e.clientY
    const now = performance.now()
    press.samples.push({ t: now, lon: engine.cam.lon, lat: engine.cam.lat })
    press.samples = press.samples.filter(s => now - s.t < 90)
    kickRef.current()
  }

  const endPress = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const engine = engineRef.current
    pointersRef.current.delete(e.pointerId)
    if (pinchRef.current) {
      if (pointersRef.current.size >= 2) {
        pinchRef.current = pinchOf()
        return
      }
      // One finger left: carry on as a pan from where it is, with no jump.
      pinchRef.current = null
      const [rest] = [...pointersRef.current.values()]
      if (rest && pressRef.current) {
        pressRef.current.x = rest.x
        pressRef.current.y = rest.y
        pressRef.current.samples = []
        return
      }
    }
    const press = pressRef.current
    pressRef.current = null
    if (!engine) return
    engine.holds.delete('drag')
    if (!press) {
      kickRef.current()
      return
    }
    setDragging(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    if (press.moved) {
      // Only the last moments count: a drag held still before letting go
      // doesn't glide.
      const released = performance.now()
      const s = press.samples.filter(sample => released - sample.t < 90)
      // Let go with the country lost: straight back, no glide first.
      if (engine.holds.has('open') && engine.lost()) {
        engine.snapHome()
        return
      }
      if (!engine.reduced && s.length > 1) {
        const a = s[0]
        const b = s[s.length - 1]
        const span = Math.max(b.t - a.t, 16)
        // Summed step by step, each unwrapped, so a drag across the
        // antimeridian reads as the few degrees it moved, not most of a turn.
        let dLon = 0
        for (let i = 1; i < s.length; i++) dLon += wrap(s[i].lon - s[i - 1].lon)
        engine.velocity = [dLon / span, (b.lat - a.lat) / span]
      }
      kickRef.current()
      return
    }
    kickRef.current()
    // A double tap in a country returns to its fitted frame.
    if (e.pointerType === 'touch' && engine.holds.has('open')) {
      const now = performance.now()
      const last = lastTapRef.current
      if (last && now - last.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30) {
        lastTapRef.current = null
        engine.snapHome()
        return
      }
      lastTapRef.current = { t: now, x: e.clientX, y: e.clientY }
    }
    if (!cancelled && press.id) callbacks.current.onSelect(press.id)
  }

  // The wheel or a trackpad pinch zooms an open country toward the pointer.
  // A native listener, since React's is passive and can't keep the page
  // from scrolling.
  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const onWheel = (e: WheelEvent) => {
      const engine = engineRef.current
      if (!engine?.holds.has('open')) return
      e.preventDefault()
      if (!canMove()) return
      const lines = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? engine.h : 1
      // A trackpad pinch arrives as a wheel with ctrlKey and small deltas.
      const rate = e.ctrlKey ? 0.01 : 0.0022
      const from = engine.zoom?.k ?? engine.cam.k
      const [ax, ay] = local(e.clientX, e.clientY)
      engine.zoomTo(from * Math.exp(-e.deltaY * lines * rate), ax, ay)
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => box.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // + and - zoom, the arrows pan and 0 returns, while the map has focus.
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const engine = engineRef.current
    if (!engine || !canMove() || e.target !== e.currentTarget) return
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const { w, h } = engine
    const from = engine.zoom?.k ?? engine.cam.k
    const step = 60
    const pans: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    }
    if (e.key === '+' || e.key === '=') engine.zoomTo(from * 1.4, w / 2, h / 2)
    else if (e.key === '-' || e.key === '_') engine.zoomTo(from / 1.4, w / 2, h / 2)
    else if (e.key === '0') engine.snapHome()
    else if (pans[e.key]) {
      const before = { ...engine.cam }
      engine.panBy(...pans[e.key])
      const to = { ...engine.cam }
      Object.assign(engine.cam, before)
      engine.fly(to, () => {
        engine.dirty = true
      }, { duration: 200 })
    } else return
    e.preventDefault()
  }

  const onPointerLeave = (e: React.PointerEvent) => {
    const engine = engineRef.current
    if (e.pointerType !== 'mouse' || !engine) return
    if (engine.holds.delete('hover')) kickRef.current()
  }

  // -------------------------------------------------------------------------
  // The open country's detail: 50m geometry or the US states, fetched when it
  // opens and drawn once the camera has landed.
  // -------------------------------------------------------------------------
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setGeometry(null)
    setRegions(null)
    onFailed(false)
    const request = open.regions
      ? loadRegions(open.regions.source).then(loaded => {
          if (!cancelled) setRegions(loaded)
        })
      : loadCountry(open.id).then(loaded => {
          if (!cancelled) setGeometry(restrictToBox(loaded.geometry, FILL_BOUNDS[open.id]))
        })
    request.catch(() => {
      if (!cancelled) onFailed(true)
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open?.id])

  const drawing = useMemo(() => {
    if (!settled || !open) return null
    const source: GeoPermissibleObjects | null = regions ?? geometry
    if (!source) return null

    const projection = projectionAt(settled, settled.w, settled.h).precision(0.3)
    const path = geoPath(projection)

    const shapes = regions
      ? regions.features.flatMap(f => {
          const d = path(f)
          const name = String(f.properties?.name ?? '')
          return d ? [{ key: String(f.id), name, d }] : []
        })
      : (() => {
          const d = geometry && path(geometry)
          return d ? [{ key: open.id, name: open.name, d }] : []
        })()

    const borders = regions
      ? {
          interior: path(regions.interior) ?? '',
          exterior: path(regions.exterior) ?? '',
        }
      : null

    const projected = new Map<string, Point>()
    const pins = (open.places ?? []).flatMap(place => {
      const point = projection([place.lng, place.lat])
      if (!point) return []
      projected.set(place.name, [point[0], point[1]])
      return [{ name: place.name, x: point[0], y: point[1] }]
    })

    // Each leg kept on its own, keyed by the stop it arrives at, so a row can
    // light one leg.
    const routes = (open.routes ?? []).map(route => {
      const stops = route.flatMap(name => {
        const point = projected.get(name)
        return point ? [{ name, point }] : []
      })
      const legs: { to: number; shaft: string; head: string }[] = []
      for (let i = 1; i < stops.length; i++) {
        const drawn = leg(stops[i - 1].point, stops[i].point)
        if (drawn) legs.push({ to: i, ...drawn })
      }
      const order = new Map<string, number[]>()
      stops.forEach((stop, i) => {
        order.set(stop.name, [...(order.get(stop.name) ?? []), i + 1])
      })
      return { stops, legs, order }
    })

    return { shapes, borders, pins, routes }
  }, [settled, open, geometry, regions])

  // The route and the city names wait for the camera to land on this trip:
  // drawn earlier, they would draw for one framing and jump to the next.
  const ready = landed !== null && landed === frameKey

  // The states, the hovered one and the landing, handed to the engine,
  // which raises the hovered state and lets pan and zoom start.
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.states = new Map((regions?.features ?? []).map(f => [String(f.id), f]))
    engine.activeState = activeState
    engine.landed = ready
    kickRef.current()
  }, [regions, activeState, ready])
  const nextRoute = trip !== null ? (drawing?.routes[trip] ?? null) : null
  const route = ready ? nextRoute : null

  // The detail layer is now drawn for this camera: hand its geography to the
  // engine, which projects it again whenever the camera moves.
  useLayoutEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.detailCam = drawing && settled ? settled : null
    engine.detail =
      drawing && open
        ? {
            shapes: regions
              ? new Map(regions.features.map(f => [String(f.id), f as GeoPermissibleObjects]))
              : new Map(geometry ? [[open.id, geometry as GeoPermissibleObjects]] : []),
            interior: regions?.interior ?? null,
            exterior: regions?.exterior ?? null,
            places: new Map((open.places ?? []).map(p => [p.name, [p.lng, p.lat]])),
            stops: route?.stops.map(s => s.name) ?? [],
          }
        : null
    engine.detailKey = ''
    drawRef.current()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawing, settled, route])

  useLayoutEffect(() => {
    if (!pinsRef.current || !settled || !ready) return
    const legs: Segment[] = []
    route?.stops.forEach((stop, i) => {
      if (i === 0) return
      const [ax, ay] = route.stops[i - 1].point
      const [bx, by] = stop.point
      legs.push([ax, ay, bx, by])
    })
    // The locator's corner, with a little air.
    const size = settled.w <= 600 || window.matchMedia(STACKED).matches ? 64 + 12 : 96 + 20
    const keepOut: Rect[] = [
      { left: 0, top: settled.h - size - 6, right: size + 6, bottom: settled.h },
    ]
    placeLabels(pinsRef.current, legs, keepOut)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawing, ready, trip])

  // What the route focus lights: legs by the stop they arrive at, pins by name.
  const litLegs = new Set<number>()
  const litPlaces = new Set<string>()
  if (focus) {
    if (route && focus.index !== null) {
      litLegs.add(focus.index)
      const stop = route.stops[focus.index]
      if (stop) litPlaces.add(stop.name)
    } else if (focus.place) {
      litPlaces.add(focus.place)
      route?.stops.forEach((s, i) => {
        if (s.name === focus.place) litLegs.add(i)
      })
    }
  }

  const isOpen = open !== null
  const litSet = new Set(lit)
  const showTip = (name: string, sub: string | undefined, x: number, y: number) =>
    setTip({ name, sub, x, y, flip: x > window.innerWidth - TOOLTIP_EDGE })
  /** Legs, counted by stop, so a leg too short to draw keeps the others' timing. */
  const legCount = Math.max((route?.stops.length ?? 1) - 1, 1)

  return (
    <div
      ref={boxRef}
      className={[styles.globe, dragging ? styles.dragging : '', isOpen ? styles.is_open : ''].join(
        ' '
      )}
      // The home page's globe icon has the same name, so the browser grows
      // one into the other across the navigation.
      style={{ viewTransitionName: 'travel-globe' }}
      data-trip={trip ?? undefined}
      // In a country the map takes focus for its keys.
      tabIndex={open ? 0 : undefined}
      role={open ? 'group' : undefined}
      aria-label={
        open
          ? `Map of ${open.name}. Drag to pan and scroll to zoom; plus and minus zoom, the arrow keys pan and 0 resets.`
          : undefined
      }
      onKeyDown={open ? onKeyDown : undefined}
      // Lenis smooths the page's wheel and ignores preventDefault, so without
      // this a wheel zoom in a country also scrolled the page.
      data-lenis-prevent={open ? '' : undefined}
      // On the box rather than the map, so a drag that starts on a city name
      // still pans.
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={e => endPress(e, false)}
      onPointerCancel={e => endPress(e, true)}
      onPointerLeave={onPointerLeave}
      onDoubleClick={e => {
        if (canMove() && !(e.target as Element).closest('button, a')) engineRef.current?.snapHome()
      }}
    >
      <svg
        ref={svgRef}
        className={styles.globe_svg}
        viewBox={`0 0 ${SSR_W} ${SSR_H}`}
        role='img'
        aria-label={
          open
            ? `Globe zoomed into ${open.name}`
            : 'Globe with the countries Jesse has visited filled in'
        }
      >
        <defs>
          <filter id='travel-lift-shadow' x='-20%' y='-20%' width='140%' height='140%'>
            <feGaussianBlur stdDeviation='2' />
          </filter>
        </defs>
        <path ref={sphereRef} className={styles.sphere} d={SSR_D.sphere} />
        {/* In tenths of a pixel; see fastOrtho.ts. */}
        <g transform='scale(0.1)'>
          {/* The whole graticule first paints here; once the engine runs,
              this path holds the meridians and the next the parallels,
              which turning doesn't change. */}
          <path ref={graticuleRef} className={styles.graticule} d={SSR_D.graticule} />
          <path ref={parallelsRef} className={styles.graticule} />
          <path ref={bordersRef} className={styles.borders} d={SSR_D.borders} />
        </g>
        <g className={styles.visited_layer} transform='scale(0.1)'>
          {VISITED.map((v, i) => {
            const isThis = open?.id === v.country.id
            return (
              <path
                key={v.country.id}
                ref={el => {
                  visitedRefs.current[i] = el
                }}
                d={SSR_D.visited[i]}
                data-country={v.country.id}
                className={[
                  styles.visited,
                  litSet.has(v.country.id) ? styles.active : '',
                  isThis ? styles.open_shape : '',
                  isThis && drawing ? styles.swapped : '',
                ].join(' ')}
                // Zoomed into a country, its neighbours are scenery: they
                // neither light up nor show a tooltip.
                onMouseEnter={() => {
                  if (!isOpen) onActivate(v.country.id)
                }}
                onMouseLeave={() => {
                  if (!isOpen) onActivate(null)
                  setTip(null)
                }}
                onMouseMove={e => {
                  if (isOpen || pressRef.current?.moved) return
                  showTip(v.country.name, v.country.visits?.join(', '), e.clientX, e.clientY)
                }}
              />
            )
          })}
        </g>
        {/* The raised copies, one group per country, shown only while it is
            up. The engine writes their shapes every frame. */}
        <g
          className={styles.lift_layer}
          aria-hidden='true'
        >
          {VISITED.map((v, i) => (
            <g
              key={v.country.id}
              ref={el => {
                liftRefs.current[i] = el
              }}
              style={{ display: 'none' }}
            >
              <path className={styles.lift_shadow} filter='url(#travel-lift-shadow)' />
              <path className={styles.lift_ping} />
              <path className={styles.lift_top} />
            </g>
          ))}
        </g>
        <path ref={ringRef} className={styles.ring} />

        {drawing && (
          <g className={styles.detail} ref={detailRef}>
            {drawing.shapes.map(shape => (
              <path
                key={shape.key}
                data-shape={shape.key}
                className={[
                  drawing.borders ? styles.region_fill : styles.detail_shape,
                  activeState === shape.key ? styles.region_on : '',
                ].join(' ')}
                d={shape.d}
                data-state={drawing.borders ? shape.key : undefined}
                onMouseEnter={drawing.borders ? () => onStateActivate(shape.key) : undefined}
                onMouseMove={
                  drawing.borders
                    ? e => showTip(shape.name, undefined, e.clientX, e.clientY)
                    : undefined
                }
                onMouseLeave={
                  drawing.borders
                    ? () => {
                        setTip(null)
                        onStateActivate(null)
                      }
                    : undefined
                }
                onClick={
                  drawing.borders
                    ? () => onStateActivate(activeState === shape.key ? null : shape.key)
                    : undefined
                }
              />
            ))}
            {drawing.borders && (
              <>
                <path
                  className={styles.region_line}
                  data-border='interior'
                  d={drawing.borders.interior}
                />
                <path className={styles.outline} data-border='exterior' d={drawing.borders.exterior} />
              </>
            )}
            {route && (
              // Mounted once per trip, after the landing, so the draw starts
              // then and runs once.
              <g
                key={`${open?.id}-${trip}`}
                className={`${styles.route} ${styles.playback}`}
                style={{ '--n': legCount } as React.CSSProperties}
              >
                {route.legs.map(l => (
                  <g
                    key={l.to}
                    data-leg={l.to}
                    className={litLegs.has(l.to) ? styles.leg_on : undefined}
                    style={{ '--i': l.to - 1 } as React.CSSProperties}
                  >
                    <path className={styles.route_line} d={l.shaft} pathLength={1} />
                    <path className={styles.route_head} d={l.head} />
                  </g>
                ))}
              </g>
            )}
          </g>
        )}
        {/* A hovered US state, raised and pinging, drawn by the engine. */}
        <g className={styles.lift_layer} aria-hidden='true'>
          {Array.from({ length: STATE_POOL }, (_, slot) => (
            <g
              key={slot}
              ref={el => {
                stateLiftRefs.current[slot] = el
              }}
              style={{ display: 'none' }}
            >
              <path className={styles.lift_shadow} filter='url(#travel-lift-shadow)' />
              <path className={styles.lift_ping} />
              <path className={styles.lift_top} />
            </g>
          ))}
        </g>
      </svg>

      {drawing && drawing.pins.length > 0 && (
        <div
          className={`${styles.pins} ${ready ? '' : styles.pins_moving}`}
          ref={pinsRef}
          // Remounted on each landing, so the names fade in again with the route.
          key={ready ? `${frameKey}` : 'moving'}
        >
          {drawing.pins.map(pin => {
            const order = route?.order.get(pin.name)
            const on = litPlaces.has(pin.name)
            // A name shows when the line reaches its first stop.
            const at = order ? (3 * (order[0] - 1)) / legCount : 0
            return (
              <span
                key={pin.name}
                data-pin=''
                data-name={pin.name}
                // Greyed for the trip being flown to, before its route draws.
                data-off={nextRoute && !nextRoute.order.has(pin.name) ? '' : undefined}
                data-on={on ? '' : undefined}
                data-x={pin.x}
                data-y={pin.y}
                className={styles.pin}
                style={
                  {
                    transform: `translate(${pin.x}px,${pin.y}px)`,
                    '--at': `${at.toFixed(3)}s`,
                  } as React.CSSProperties
                }
                onMouseEnter={() => onFocusPlace(pin.name)}
                onMouseLeave={() => onFocusPlace(null)}
              >
                <span data-pin-leader='' className={styles.pin_leader} />
                <span className={styles.pin_dot} />
                <span data-pin-label='' className={styles.pin_label}>
                  {order && <span className={styles.pin_order}>{order.join(',')}</span>}
                  {pin.name}
                </span>
              </span>
            )
          })}
        </div>
      )}

      {/* Only once the camera has landed, so it never sits over a globe that
          is still showing the whole world. */}
      {open && settled && <Locator country={open} onClose={onClose} />}

      {!open && (
        <button
          type='button'
          className={styles.play}
          onClick={togglePlay}
          // Its own layer in the transition with the home page's icon, so it
          // fades in with the page instead of riding in on the growing globe.
          style={{ viewTransitionName: 'travel-globe-control' }}
          aria-label={running ? 'Stop the globe turning' : 'Start the globe turning'}
        >
          <svg viewBox='0 0 12 12' aria-hidden='true'>
            {running ? (
              <path d='M3.5 2.5v7M8.5 2.5v7' />
            ) : (
              <path d='M4 2.2v7.6L9.8 6z' className={styles.play_fill} />
            )}
          </svg>
        </button>
      )}

      {tip && !dragging && (
        <div
          className={`${styles.tooltip} ${tip.flip ? styles.flip : ''}`}
          style={{ left: tip.x, top: tip.y }}
          aria-hidden='true'
        >
          {tip.name}
          {tip.sub && <span className={styles.tip_sub}>{tip.sub}</span>}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// The locator: the whole world at k=1, turned to the open country and holding
// still, in the corner of a zoomed view. Clicking it goes back to the globe.
// ---------------------------------------------------------------------------

const LOCATOR = 100

const Locator = ({
  country,
  onClose,
}: {
  country: TravelCountryType
  onClose: () => void
}) => {
  const paths = useMemo(() => {
    const v = byId.get(country.id)
    if (!v) return null
    const projection = geoOrthographic()
      .rotate([-v.centre[0], -clampLat(v.centre[1])])
      .scale(LOCATOR / 2 - 1)
      .translate([LOCATOR / 2, LOCATOR / 2])
      .clipAngle(90)
      .precision(1)
    const path = geoPath(projection)
    return {
      sphere: path(SPHERE) ?? '',
      borders: path(BORDERS) ?? '',
      country: path(v.geometry) ?? '',
    }
  }, [country.id])

  if (!paths) return null
  return (
    <button
      type='button'
      className={styles.locator}
      onClick={onClose}
      aria-label={`Back to the globe from ${country.name}`}
    >
      <svg viewBox={`0 0 ${LOCATOR} ${LOCATOR}`} aria-hidden='true'>
        <path className={styles.locator_sphere} d={paths.sphere} />
        <path className={styles.locator_borders} d={paths.borders} />
        <path className={styles.locator_country} d={paths.country} />
      </svg>
    </button>
  )
}

export default Globe
