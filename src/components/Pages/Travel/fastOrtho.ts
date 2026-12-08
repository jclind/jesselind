// A fast path for drawing the world layers while the whole globe fits in its
// box, which is every frame of the constant turn.
//
// d3's geoPath does the same job in general: it rotates each point with trig,
// tests it against the horizon, projects it and, with resampling on, checks
// every segment's midpoint. The turn spent about 4.5ms a frame there (280ms
// of main thread a second). Here each point's sines and cosines are worked out
// once, so a frame's rotation is a few multiplications per point, with the
// horizon handled the way d3's clipAngle(90) handles it.
//
// The points match d3's geoOrthographic().clipAngle(90).precision(0): the
// same rotation, the same horizon crossings. The 110m data is dense enough
// that d3's resampling never adds a point at this size (its output with
// precision 0 and 1 is identical). The graticule isn't, so `graticule` gives
// it a point every 2.5 degrees, where d3 bent its meridians by resampling.
// Polygons that cross the horizon need d3's ring stitching along the limb, so
// for those `polygon` returns null and the caller falls back to d3.
//
// Coordinates come out in whole tenths of a pixel, drawn under
// scale(0.1). Turning a whole number into text is several times faster than
// a fraction, and the strings are shorter for the browser to parse.

const RAD = Math.PI / 180

/** Lines or rings, with each point's trig worked out once. */
export type Packed = {
  cosLam: Float64Array
  sinLam: Float64Array
  cosPhi: Float64Array
  sinPhi: Float64Array
  /** Where each line or ring starts, plus the total at the end. */
  starts: Int32Array
}

const pack = (lines: GeoJSON.Position[][]): Packed => {
  const total = lines.reduce((n, l) => n + l.length, 0)
  const p: Packed = {
    cosLam: new Float64Array(total),
    sinLam: new Float64Array(total),
    cosPhi: new Float64Array(total),
    sinPhi: new Float64Array(total),
    starts: new Int32Array(lines.length + 1),
  }
  let i = 0
  lines.forEach((line, n) => {
    p.starts[n] = i
    for (const [lon, lat] of line) {
      p.cosLam[i] = Math.cos(lon * RAD)
      p.sinLam[i] = Math.sin(lon * RAD)
      p.cosPhi[i] = Math.cos(lat * RAD)
      p.sinPhi[i] = Math.sin(lat * RAD)
      i++
    }
  })
  p.starts[lines.length] = i
  return p
}

const packedLines = new WeakMap<object, Packed>()

/** Whether two points are the same place: 180°E and 180°W are. */
const samePlace = (a: GeoJSON.Position, b: GeoJSON.Position) =>
  Math.abs(a[1] - b[1]) < 1e-9 &&
  (Math.abs(a[0] - b[0]) < 1e-9 || Math.abs(Math.abs(a[0] - b[0]) - 360) < 1e-9)

/**
 * A MultiLineString's points, packed once and kept for the object's life. A
 * point in the same place as the one before is dropped, as d3's clipping
 * drops it: the mesh repeats a point where it joins two arcs, and a line
 * crossing the antimeridian has one at 180 and again at -180.
 */
export const packLines = (geometry: GeoJSON.MultiLineString): Packed => {
  let hit = packedLines.get(geometry)
  if (!hit) {
    hit = pack(
      geometry.coordinates.map(line => line.filter((q, i) => i === 0 || !samePlace(q, line[i - 1])))
    )
    packedLines.set(geometry, hit)
  }
  return hit
}

/**
 * A polygon's rings, without each ring's closing point: d3 streams a ring
 * without it and closes the path instead.
 */
export const packPolygon = (geometry: GeoJSON.Geometry): Packed | null => {
  const rings =
    geometry.type === 'Polygon'
      ? geometry.coordinates
      : geometry.type === 'MultiPolygon'
        ? geometry.coordinates.flat()
        : null
  return rings ? pack(rings.map(r => r.slice(0, -1))) : null
}

/** One frame's camera, in the terms the projection needs. */
export type Frame = {
  r: number
  tx: number
  ty: number
  cosL: number
  sinL: number
  cosP: number
  sinP: number
}

/** The frame for d3's rotate([-lon, -lat]), scale(r), translate([tx, ty]). */
export const frameFor = (lon: number, lat: number, r: number, tx: number, ty: number): Frame => ({
  r,
  tx,
  ty,
  cosL: Math.cos(-lon * RAD),
  sinL: Math.sin(-lon * RAD),
  cosP: Math.cos(-lat * RAD),
  sinP: Math.sin(-lat * RAD),
})

/** A pixel position as whole tenths, for path data drawn under scale(0.1). */
const tenth = (x: number) => Math.round(x * 10)

// Scratch for one point at a time: the rotated unit vector, whose first part
// is the distance in front of the horizon plane.
let vx = 0
let vy = 0
let vz = 0

const rotate = (p: Packed, i: number, f: Frame) => {
  const cl = p.cosLam[i] * f.cosL - p.sinLam[i] * f.sinL
  const sl = p.sinLam[i] * f.cosL + p.cosLam[i] * f.sinL
  const x0 = p.cosPhi[i] * cl
  const z0 = p.sinPhi[i]
  vx = x0 * f.cosP - z0 * f.sinP
  vy = p.cosPhi[i] * sl
  vz = z0 * f.cosP + x0 * f.sinP
}

/**
 * Lines clipped at the horizon, as path data. A line that goes behind the
 * globe ends where it crosses the horizon and starts again where it comes
 * back, at the crossing point on the great circle between the two points.
 */
export const lines = (p: Packed, f: Frame): string => {
  let out = ''
  const { r, tx, ty } = f
  // A move waits for the line that follows it: a lone point draws nothing,
  // and d3 leaves it out.
  let move = ''
  const moveTo = (x: number, y: number) => {
    move = 'M' + tenth(x) + ',' + tenth(y)
  }
  const lineTo = (x: number, y: number) => {
    if (move) {
      out += move
      move = ''
    }
    out += 'L' + tenth(x) + ',' + tenth(y)
  }
  for (let n = 0; n + 1 < p.starts.length; n++) {
    const start = p.starts[n]
    const end = p.starts[n + 1]
    let px = 0
    let py = 0
    let pz = 0
    let pv = false
    let drawing = false
    move = ''
    for (let i = start; i < end; i++) {
      rotate(p, i, f)
      const v = vx > 0
      if (i > start && v !== pv) {
        // Where the segment crosses the horizon plane, put back on the sphere.
        const t = px / (px - vx)
        const cy = py + (vy - py) * t
        const cz = pz + (vz - pz) * t
        const len = Math.hypot(cy, cz) || 1
        const sx = tx + (r * cy) / len
        const sy = ty - (r * cz) / len
        if (v) moveTo(sx, sy)
        else lineTo(sx, sy)
        drawing = v
      }
      if (v) {
        if (drawing) lineTo(tx + r * vy, ty - r * vz)
        else moveTo(tx + r * vy, ty - r * vz)
        drawing = true
      }
      px = vx
      py = vy
      pz = vz
      pv = v
    }
  }
  return out
}

/**
 * A polygon as path data when it is wholly in front of the horizon, '' when
 * wholly behind, and null when it crosses, for d3 to stitch along the limb.
 */
export const polygon = (p: Packed, f: Frame): string | null => {
  const total = p.starts[p.starts.length - 1]
  let front = 0
  for (let i = 0; i < total; i++) {
    rotate(p, i, f)
    if (vx > 0) front++
  }
  if (front === 0) return ''
  if (front < total) return null
  let out = ''
  const { r, tx, ty } = f
  for (let n = 0; n + 1 < p.starts.length; n++) {
    for (let i = p.starts[n]; i < p.starts[n + 1]; i++) {
      rotate(p, i, f)
      out += (i === p.starts[n] ? 'M' : 'L') + tenth(tx + r * vy) + ',' + tenth(ty - r * vz)
    }
    out += 'Z'
  }
  return out
}

/**
 * A canvas-like context for d3's geoPath that writes path data in tenths, so
 * d3's drawing (zoomed views, a country crossing the horizon) matches the
 * fast path's units.
 */
export const tenthsContext = () => {
  let d = ''
  return {
    moveTo: (x: number, y: number) => {
      d += 'M' + tenth(x) + ',' + tenth(y)
    },
    lineTo: (x: number, y: number) => {
      d += 'L' + tenth(x) + ',' + tenth(y)
    },
    closePath: () => {
      d += 'Z'
    },
    arc: () => {},
    beginPath: () => {},
    /** The path data written since the last take. */
    take: () => {
      const out = d
      d = ''
      return out
    },
  }
}

/**
 * The 10-degree graticule split for the turn. Parallels don't change as the
 * globe turns about its axis, only as it tilts or resizes, so they are drawn
 * once per tilt and size. Meridians are great circles that d3 stored as three
 * points and bent by resampling; here they get a point every 2.5 degrees, the
 * spacing the parallels already have, which keeps every chord within 0.1px of
 * the curve at this size.
 */
export const graticule = (lines: GeoJSON.Position[][]) => {
  const meridians: GeoJSON.Position[][] = []
  const parallels: GeoJSON.Position[][] = []
  for (const line of lines) {
    const [first, last] = [line[0], line[line.length - 1]]
    if (first[0] === last[0]) {
      const dense: GeoJSON.Position[] = []
      for (let lat = -90; lat <= 90; lat += 2.5) {
        dense.push([first[0], Math.max(first[1], Math.min(last[1], lat))])
      }
      meridians.push(dense)
    } else {
      parallels.push(line)
    }
  }
  return {
    meridians: packLines({ type: 'MultiLineString', coordinates: meridians }),
    parallels: packLines({ type: 'MultiLineString', coordinates: parallels }),
  }
}
