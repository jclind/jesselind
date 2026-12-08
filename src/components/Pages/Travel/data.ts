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
