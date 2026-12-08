// Rasterises the world into a 1-degree grid for the home page's globe icon and
// writes it to public/geo/mini-globe.json, plus a half-degree copy,
// mini-globe-fine.json, that the icon loads at 52px and up.
//
// The icon is ~30px across, so a degree is already finer than a pixel at 2x
// (the disc spans 180 degrees in ~60 device pixels). At that size a vector
// globe buys nothing a grid can't show, and it would cost the homepage d3-geo
// plus polygon clipping at the horizon. A grid needs neither: the icon looks
// up each pixel's longitude and latitude in it, which is a few thousand array
// reads a frame and no geo library at all.
//
// Each cell is ocean, land or visited. Visited follows the travel globe: the
// countries in travelCountries, trimmed by FILL_BOUNDS, with the US cut to the
// lower 48 because Alaska and Hawaii aren't among the visited states. A cell
// is sampled 3x3 and counts as land on a majority, but as visited from a third,
// so Switzerland and the Dominican Republic keep a cell or two instead of
// rounding away.
//
// The grid is stored as runs, row-major from the north-west corner: each number
// is length * 3 + class (0 ocean, 1 land, 2 visited).
//
// Run: npm run geo, which runs this after build-country-geo.mjs, so editing
// travel.ts and re-running it keeps the icon in step with the travel page.

import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { feature } from 'topojson-client'
import { geoBounds, geoContains } from 'd3-geo'
import { travelCountries, FILL_BOUNDS } from '../src/assets/data/travel.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SUB = 3
// Same box as LOWER_48 in the travel globe.
const LOWER_48 = [-125, 24, -66, 50]

const world = JSON.parse(
  readFileSync(join(root, 'node_modules/world-atlas/countries-110m.json'), 'utf8'),
)
const countries = feature(world, world.objects.countries).features.map(f => {
  const [[w, s], [e, n]] = geoBounds(f)
  // geoBounds wraps west > east for a shape across the antimeridian (Russia,
  // Fiji); treat those as spanning every longitude rather than none.
  return { f, s, n, w, e, wraps: w > e }
})

const visitedIds = new Map(
  travelCountries.map(c => [c.id, FILL_BOUNDS[c.id] ?? (c.id === '840' ? LOWER_48 : null)]),
)

const inBox = (box, lon, lat) =>
  !box || (lon >= box[0] && lon <= box[2] && lat >= box[1] && lat <= box[3])

const classify = (lon, lat) => {
  for (const c of countries) {
    if (lat < c.s || lat > c.n) continue
    if (!c.wraps && (lon < c.w || lon > c.e)) continue
    if (!geoContains(c.f, [lon, lat])) continue
    const id = String(c.f.id)
    return visitedIds.has(id) && inBox(visitedIds.get(id), lon, lat) ? 2 : 1
  }
  return 0
}

const build = (perDeg, file) => {
  const W = 360 * perDeg
  const H = 180 * perDeg
  const grid = new Uint8Array(W * H)
  for (let row = 0; row < H; row++) {
    for (let col = 0; col < W; col++) {
      let land = 0
      let visited = 0
      for (let i = 0; i < SUB; i++) {
        for (let j = 0; j < SUB; j++) {
          const lon = -180 + (col + (j + 0.5) / SUB) / perDeg
          const lat = 90 - (row + (i + 0.5) / SUB) / perDeg
          const k = classify(lon, lat)
          if (k) land++
          if (k === 2) visited++
        }
      }
      const n = SUB * SUB
      grid[row * W + col] = visited * 3 >= n ? 2 : land * 2 > n ? 1 : 0
    }
  }

  const runs = []
  let start = 0
  for (let i = 1; i <= grid.length; i++) {
    if (i === grid.length || grid[i] !== grid[start]) {
      runs.push((i - start) * 3 + grid[start])
      start = i
    }
  }

  writeFileSync(join(root, 'public/geo', file), JSON.stringify({ w: W, h: H, runs }) + '\n')
  const counts = [0, 0, 0]
  grid.forEach(k => counts[k]++)
  console.log(
    `${file}: ${runs.length} runs, ocean ${counts[0]}, land ${counts[1]}, visited ${counts[2]}`,
  )
}

build(1, 'mini-globe.json')
// Half a degree, for the larger icon sizes, where a 1-degree cell is about a
// device pixel at 2x and the coasts start to look lumpy.
build(2, 'mini-globe-fine.json')
