import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import NavHeader from '../../Common/NavHeader'
import Globe, { type RouteFocus } from './Globe'
import { CountryBody, CountryHead, IndexSheet } from './Sheet'
import { loadCountry, loadRegions } from './countryGeometry'
import { generateSlug } from '../../../util/pathFunctions'
import { travelCountries } from '../../../assets/data/travel'
import type { TravelCountryType } from '../../../assets/data/travel'
import styles from './Travel.module.scss'
// Global, not a module: view-transition rules hang off <html>, and only this
// page loads this file.
import './globeTransition.scss'

const navLinks = [
  { name: 'jesselind', src: '/' },
  { name: 'files', src: '/files' },
  { name: 'travel', src: '/files/travel' },
]

// URL state is the current page's: see "The open country and its trip live in
// the URL" in the repo's CLAUDE.md.
const slugFor = (country: { name: string }) => generateSlug(country.name)

const defaultTrip = (country: TravelCountryType) =>
  country.routes?.length === 1 ? 0 : null

const fromSearch = (search: string) => {
  const params = new URLSearchParams(search)
  const slug = params.get('country')
  const country = slug ? travelCountries.find(c => slugFor(c) === slug) : undefined
  if (!country) return { id: null, trip: null }
  const asked = Number(params.get('trip'))
  const exists =
    Number.isInteger(asked) && asked >= 1 && asked <= (country.routes?.length ?? 0)
  return { id: country.id, trip: exists ? asked - 1 : defaultTrip(country) }
}

const urlFor = (country: TravelCountryType, trip: number | null) => {
  const parts = [`country=${slugFor(country)}`]
  if (trip !== null && trip !== defaultTrip(country)) parts.push(`trip=${trip + 1}`)
  return `?${parts.join('&')}`
}

const worldUrl = () => window.location.pathname

/** Whether this entry was opened from the world, so back closes the country. */
const wasPushed = () => Boolean(window.history.state?.country)

const warm = (country: TravelCountryType) => {
  const request = country.regions
    ? loadRegions(country.regions.source)
    : loadCountry(country.id)
  request.catch(() => {})
}

/** How long the world shows before a linked country flies in. */
const LINK_HOLD_MS = 450
/**
 * How long a hover or focus rests on a country before its detail file is
 * fetched. Sweeping the pointer across the index fetched every country it
 * crossed, the US's 92 KB among them. A click doesn't wait: the globe fetches
 * on open, and the flight covers it.
 */
const WARM_DWELL_MS = 250
/** Below this width the globe stacks between the head and the body. */
const STACKED = '(max-width: 992px)'

const Travel = () => {
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // A linked country's sheet shows at once, so nothing below it moves later;
  // only the globe waits a beat before it flies in.
  const [heldId, setHeldId] = useState<string | null>(null)
  const [trip, setTrip] = useState<number | null>(null)
  const [failed, setFailed] = useState(false)
  const [restoreId, setRestoreId] = useState<string | null>(null)
  const [focusSheet, setFocusSheet] = useState(false)
  const [routeFocus, setRouteFocus] = useState<RouteFocus | null>(null)
  const [activeState, setActiveState] = useState<string | null>(null)
  const pushedRef = useRef(false)
  const flightRef = useRef<number | undefined>(undefined)
  const warmRef = useRef<number | undefined>(undefined)
  const openerRef = useRef<string | null>(null)
  const globeRef = useRef<HTMLDivElement>(null)

  const activate = useCallback((id: string | null) => {
    setHoverId(id)
    clearTimeout(warmRef.current)
    const country = id && travelCountries.find(c => c.id === id)
    if (country) warmRef.current = window.setTimeout(() => warm(country), WARM_DWELL_MS)
  }, [])
  useEffect(() => () => clearTimeout(warmRef.current), [])

  const show = useCallback((id: string) => {
    clearTimeout(flightRef.current)
    setHeldId(null)
    setSelectedId(id)
    setRouteFocus(null)
    setActiveState(null)
    setHoverId(null)
    // Stacked, the row is below the map, so bring the map up to watch the flight.
    const globe = globeRef.current
    if (globe && window.matchMedia(STACKED).matches) {
      const top = globe.getBoundingClientRect().top
      if (top < 0) {
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
      }
    }
  }, [])

  const open = useCallback(
    (id: string) => {
      const country = travelCountries.find(c => c.id === id)
      if (!country) return
      const first = defaultTrip(country)
      if (selectedId) {
        // Country to country stays one entry, so back still means the world.
        window.history.replaceState(window.history.state, '', urlFor(country, first))
      } else {
        // Only a row can take focus back; a click on the globe has nothing to
        // return to.
        const focused = document.activeElement as HTMLElement | null
        openerRef.current = focused?.getAttribute('data-row') ?? null
        setFocusSheet(true)
        window.history.pushState({ country: id }, '', urlFor(country, first))
        pushedRef.current = true
      }
      show(id)
      setTrip(first)
    },
    [show, selectedId]
  )

  const selectTrip = useCallback(
    (next: number | null) => {
      setTrip(next)
      setRouteFocus(null)
      const country = travelCountries.find(c => c.id === selectedId)
      if (!country) return
      window.history.replaceState(window.history.state, '', urlFor(country, next))
    },
    [selectedId]
  )

  const finishClose = useCallback(() => {
    setSelectedId(null)
    setFocusSheet(false)
    setRouteFocus(null)
    setActiveState(null)
    setRestoreId(openerRef.current)
    openerRef.current = null
  }, [])

  const close = useCallback(() => {
    // A linked load still in its hold would otherwise fly into the country
    // it named after the visitor had closed it.
    clearTimeout(flightRef.current)
    setHeldId(null)
    if (pushedRef.current) {
      pushedRef.current = false
      window.history.back()
      return
    }
    window.history.replaceState(null, '', worldUrl())
    finishClose()
  }, [finishClose])

  useEffect(() => {
    const linked = fromSearch(window.location.search)

    if (linked.id) {
      pushedRef.current = wasPushed()
      const country = travelCountries.find(c => c.id === linked.id)!
      warm(country)
      setTrip(linked.trip)
      const canonical = urlFor(country, linked.trip)
      if (canonical !== window.location.search) {
        window.history.replaceState(window.history.state, '', canonical)
      }
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        show(linked.id)
      } else {
        setSelectedId(country.id)
        setHeldId(country.id)
        flightRef.current = window.setTimeout(() => show(country.id), LINK_HOLD_MS)
      }
    } else if (new URLSearchParams(window.location.search).has('country')) {
      window.history.replaceState(null, '', worldUrl())
    }

    const onPop = () => {
      clearTimeout(flightRef.current)
      setHeldId(null)
      const back = fromSearch(window.location.search)
      pushedRef.current = back.id !== null && wasPushed()
      setTrip(back.trip)
      if (back.id) {
        setSelectedId(back.id)
      } else {
        finishClose()
      }
    }
    window.addEventListener('popstate', onPop)
    return () => {
      clearTimeout(flightRef.current)
      window.removeEventListener('popstate', onPop)
    }
  }, [show, finishClose])

  // The page's inline script hides the sheet on a linked load. Show it again
  // once the country is on it, before the browser paints, or straight away
  // when the link names no country we know.
  useLayoutEffect(() => {
    const html = document.documentElement
    if (!html.hasAttribute('data-travel-linked')) return
    if (selectedId || !fromSearch(window.location.search).id) {
      html.removeAttribute('data-travel-linked')
    }
  }, [selectedId])

  // Escape closes from anywhere on the page. The sheet is a side panel, not a
  // modal, so Tab is left alone.
  useEffect(() => {
    if (!selectedId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedId, close])

  const onRestored = useCallback(() => setRestoreId(null), [])

  const selected = selectedId
    ? (travelCountries.find(c => c.id === selectedId) ?? null)
    : null
  const lit = hoverId ? [hoverId] : []

  return (
    <div className={`${styles.travel} notes-style-page`}>
      <div className={styles.layout} data-mode={selected ? 'country' : 'world'}>
        <div className={styles.nav}>
          <NavHeader links={navLinks} />
        </div>

        <div className={styles.head}>
          {selected && (
            <CountryHead
              country={selected}
              trip={trip}
              onTripChange={selectTrip}
              onClose={close}
              failed={failed}
              focusOnOpen={focusSheet}
            />
          )}
        </div>

        <div className={styles.globe_col} ref={globeRef}>
          <Globe
            lit={selected ? [] : lit}
            onActivate={activate}
            onSelect={open}
            onClose={close}
            open={selected && selected.id !== heldId ? selected : null}
            trip={trip}
            focus={routeFocus}
            onFocusPlace={place => setRouteFocus(place ? { index: null, place } : null)}
            activeState={activeState}
            onStateActivate={setActiveState}
            onFailed={setFailed}
          />
        </div>

        <div className={styles.body}>
          {selected ? (
            <CountryBody
              country={selected}
              trip={trip}
              focus={routeFocus}
              onFocus={setRouteFocus}
              activeState={activeState}
              onStateActivate={setActiveState}
            />
          ) : (
            <IndexSheet
              lit={lit}
              onRowActivate={activate}
              onOpen={open}
              restoreId={restoreId}
              onRestored={onRestored}
            />
          )}
        </div>
      </div>
    </div>
  )
}

export default Travel
