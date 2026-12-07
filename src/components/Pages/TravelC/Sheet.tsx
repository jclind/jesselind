import React, { useEffect, useRef, useState } from 'react'
import BackButton from '../../Common/BackButton'
import { travelCountries, type TravelCountryType } from '../../../assets/data/travel'
import { loadRegions } from './countryGeometry'
import { pad, placesInVisitOrder, TOTALS } from './data'
import type { RouteFocus } from './Globe'
import styles from './TravelC.module.scss'

/** The places column: a count of pins, or of states for a country with them. */
const placesCell = (country: TravelCountryType) => {
  if (country.regions) return `${country.regions.visited.length} states`
  // A country visited with no city pinned, like the Bahamas: an en dash says
  // "none recorded" where a blank cell would read as missing data.
  return country.places?.length ? String(country.places.length) : '–'
}

const COPIED_MS = 1600
const COPY_TIMEOUT_MS = 1200

// ---------------------------------------------------------------------------
// The world: totals, then the numbered index.
// ---------------------------------------------------------------------------

export type IndexSheetProps = {
  lit: string[]
  onRowActivate: (id: string | null) => void
  onOpen: (id: string) => void
  /** The row to hand focus back to once the index is on screen again. */
  restoreId: string | null
  onRestored: () => void
}

export const IndexSheet = ({
  lit,
  onRowActivate,
  onOpen,
  restoreId,
  onRestored,
}: IndexSheetProps) => {
  const listRef = useRef<HTMLOListElement>(null)

  // Closing a country brings the index back, so the row that opened it is a
  // new element by now. Find it again by id.
  useEffect(() => {
    if (!restoreId) return
    listRef.current
      ?.querySelector<HTMLButtonElement>(`[data-row="${restoreId}"]`)
      ?.focus({ preventScroll: true })
    onRestored()
  }, [restoreId, onRestored])

  return (
    <div className={styles.sheet}>
      <div className={styles.totals}>
        {TOTALS.map(total => (
          <div key={total.label} className={styles.total}>
            <span className={styles.total_value}>{total.value}</span>
            <span className={styles.total_label}>{total.label}</span>
          </div>
        ))}
      </div>

      <div className={styles.table}>
        <div className={`${styles.grid} ${styles.head_row}`} aria-hidden='true'>
          <span />
          <span>country</span>
          <span className={styles.when_head}>when</span>
          <span className={styles.num}>places</span>
        </div>
        <ol ref={listRef} className={styles.rows}>
          {travelCountries.map((country, i) => (
            <li key={country.id}>
              <button
                type='button'
                data-row={country.id}
                className={`${styles.grid} ${styles.row} ${
                  lit.includes(country.id) ? styles.active : ''
                }`}
                onMouseEnter={() => onRowActivate(country.id)}
                onMouseLeave={() => onRowActivate(null)}
                onFocus={() => onRowActivate(country.id)}
                onBlur={() => onRowActivate(null)}
                onClick={() => onOpen(country.id)}
              >
                <span className={styles.no}>{pad(i + 1)}</span>
                <span className={styles.name}>{country.name}</span>
                <span className={styles.when}>
                  {country.visits?.map((visit, j) => (
                    <span key={j}>
                      {visit}
                      {j < (country.visits?.length ?? 0) - 1 ? ',' : ''}
                    </span>
                  ))}
                </span>
                <span className={`${styles.num} ${styles.count}`}>{placesCell(country)}</span>
              </button>
            </li>
          ))}
        </ol>
      </div>

      <BackButton href='/files/' />
    </div>
  )
}

// ---------------------------------------------------------------------------
// One country, in two parts so a phone can put the map between them: the head
// (name, close, dates or trips) and the body (the list, copy link, ../).
// ---------------------------------------------------------------------------

export type CountryHeadProps = {
  country: TravelCountryType
  trip: number | null
  onTripChange: (trip: number | null) => void
  onClose: () => void
  failed: boolean
  focusOnOpen: boolean
}

export const CountryHead = ({
  country,
  trip,
  onTripChange,
  onClose,
  failed,
  focusOnOpen,
}: CountryHeadProps) => {
  const closeRef = useRef<HTMLButtonElement>(null)

  // Focus lands on close when the country was opened by a click or a key.
  useEffect(() => {
    if (focusOnOpen) closeRef.current?.focus({ preventScroll: true })
  }, [focusOnOpen])

  const trips = (country.routes?.length ?? 0) > 1 ? country.visits : undefined
  // One grey line under the name: the dates, and for the US the state count.
  const facts = [
    ...(trips ? [] : (country.visits ?? [])),
    ...(country.regions ? [`${country.regions.visited.length} states`] : []),
  ]

  return (
    <div className={styles.sheet} data-trip={trip ?? undefined}>
      <div className={styles.country_head}>
        <h2 className={styles.country_name}>{country.name}</h2>
        <div className={styles.head_controls}>
          <button
            ref={closeRef}
            type='button'
            className={styles.action}
            onClick={onClose}
            aria-label={`Close ${country.name}`}
          >
            close
          </button>
        </div>
      </div>

      {facts.length > 0 && <p className={styles.dates}>{facts.join(' · ')}</p>}

      {trips && (
        <div className={styles.trips} role='group' aria-label='Trips'>
          <button
            type='button'
            className={styles.trip}
            aria-pressed={trip === null}
            onClick={() => onTripChange(null)}
          >
            all
          </button>
          {trips.map((label, i) => (
            <button
              key={i}
              type='button'
              className={styles.trip}
              data-trip={i}
              aria-pressed={trip === i}
              onClick={() => onTripChange(trip === i ? null : i)}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {failed && <p className={styles.dates}>Map unavailable. Try reloading.</p>}
    </div>
  )
}

export type CountryBodyProps = {
  country: TravelCountryType
  trip: number | null
  focus: RouteFocus | null
  onFocus: (focus: RouteFocus | null) => void
  activeState: string | null
  onStateActivate: (id: string | null) => void
}

export const CountryBody = ({
  country,
  trip,
  focus,
  onFocus,
  activeState,
  onStateActivate,
}: CountryBodyProps) => {
  const [copyState, setCopyState] = useState<'idle' | 'done' | 'failed'>('idle')
  // The US lists its states, read from the same file the map draws, which
  // holds only the visited ones.
  const [states, setStates] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    setStates([])
    if (!country.regions) return
    let cancelled = false
    loadRegions(country.regions.source)
      .then(layer => {
        if (cancelled) return
        setStates(
          layer.features
            .map(f => ({ id: String(f.id), name: String(f.properties?.name ?? '') }))
            .filter(s => s.name)
            .sort((a, b) => a.name.localeCompare(b.name))
        )
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [country.regions])

  const copyLink = async () => {
    let timer: number | undefined
    try {
      await Promise.race([
        navigator.clipboard.writeText(window.location.href),
        new Promise((_, reject) => {
          timer = window.setTimeout(reject, COPY_TIMEOUT_MS)
        }),
      ])
      setCopyState('done')
    } catch {
      setCopyState('failed')
    } finally {
      clearTimeout(timer)
    }
  }

  useEffect(() => {
    if (copyState === 'idle') return
    const timer = setTimeout(() => setCopyState('idle'), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copyState])

  useEffect(() => {
    setCopyState('idle')
  }, [trip])

  const route = trip === null ? null : (country.routes?.[trip] ?? null)
  const places = placesInVisitOrder(country)

  const stopOn = (i: number, name: string) => {
    if (!focus) return false
    if (focus.index !== null) return focus.index === i
    return focus.place === name
  }

  return (
    <div className={styles.sheet} data-trip={trip ?? undefined}>
      {route ? (
        <ol className={styles.stops}>
          {route.map((name, i) => (
            <li key={i}>
              <button
                type='button'
                className={`${styles.grid_stop} ${styles.stop} ${
                  stopOn(i, name) ? styles.stop_on : ''
                }`}
                onMouseEnter={() => onFocus({ index: i, place: name })}
                onMouseLeave={() => onFocus(null)}
                onFocus={() => onFocus({ index: i, place: name })}
                onBlur={() => onFocus(null)}
              >
                <span className={styles.stop_no}>{pad(i + 1)}</span>
                <span>{name}</span>
              </button>
            </li>
          ))}
        </ol>
      ) : places.length ? (
        <ul className={styles.stops}>
          {places.map(name => (
            <li key={name}>
              <button
                type='button'
                className={`${styles.stop} ${focus?.place === name ? styles.stop_on : ''}`}
                onMouseEnter={() => onFocus({ index: null, place: name })}
                onMouseLeave={() => onFocus(null)}
                onFocus={() => onFocus({ index: null, place: name })}
                onBlur={() => onFocus(null)}
              >
                {name}
              </button>
            </li>
          ))}
        </ul>
      ) : states.length ? (
        <ul className={styles.states}>
          {states.map(state => (
            <li key={state.id}>
              <button
                type='button'
                className={`${styles.state} ${
                  activeState === state.id ? styles.stop_on : ''
                }`}
                onMouseEnter={() => onStateActivate(state.id)}
                onMouseLeave={() => onStateActivate(null)}
                onFocus={() => onStateActivate(state.id)}
                onBlur={() => onStateActivate(null)}
                onClick={() => onStateActivate(state.id)}
              >
                {state.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <button type='button' className={`${styles.action} ${styles.copy}`} onClick={copyLink}>
        {copyState === 'done'
          ? 'link copied'
          : copyState === 'failed'
            ? "couldn't copy"
            : 'copy link'}
      </button>

      <BackButton href='/files/' />
    </div>
  )
}
