import { travelCountries, type TravelCountryType } from '../../../assets/data/travel'

// Everything the sheet and the globe derive from travel.ts, in one place, so
// no count or order is typed by hand.

export const US = '840'

/** Two digits, the way a spec sheet numbers its lines. */
export const pad = (n: number) => String(n).padStart(2, '0')

export const TOTALS = [
  { value: travelCountries.length, label: 'countries' },
  {
    value: travelCountries.reduce((n, c) => n + (c.regions?.visited.length ?? 0), 0),
    label: 'states',
  },
  {
    value: travelCountries.reduce((n, c) => n + (c.places?.length ?? 0), 0),
    label: 'places',
  },
]

/**
 * A country's places in the order they were first visited: trip 1's stops as
 * they first appear, then whatever trip 2 added, then any place on no route.
 * Countries without routes keep the order travel.ts lists them in.
 */
export const placesInVisitOrder = (country: TravelCountryType): string[] => {
  const seen: string[] = []
  for (const route of country.routes ?? []) {
    for (const name of route) if (!seen.includes(name)) seen.push(name)
  }
  for (const place of country.places ?? []) {
    if (!seen.includes(place.name)) seen.push(place.name)
  }
  return seen
}

// ---------------------------------------------------------------------------
// Options the owner is comparing, read off the address. They ride along on
// every URL the page writes, so the switcher's iframe keeps its settings when
// a country opens or closes.
// ---------------------------------------------------------------------------

export type Options = { still: boolean }

export const readOptions = (search: string): Options => {
  const params = new URLSearchParams(search)
  return {
    still: params.has('still'),
  }
}

export const DEFAULT_OPTIONS: Options = { still: false }

/** The kept parameters as they stand on the address, ready to append. */
export const keptParams = (search: string) => {
  const params = new URLSearchParams(search)
  const parts: string[] = []
  for (const key of ['still']) {
    if (!params.has(key)) continue
    const value = params.get(key) ?? ''
    parts.push(value ? `${key}=${encodeURIComponent(value)}` : key)
  }
  return parts
}
