import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import styles from './WireframeGlobe.module.scss'
import type { MiniGlobe } from './miniGlobe'
import {
  GLOBE_HANDOFF,
  HOME_LON,
  TRAVEL_PATH,
  type SwapEvent,
  globeDrawn,
  takeHandoff,
  whenLanded,
  writeHandoff,
} from './globeHandoff'

/**
 * Sized 52px against the kanji logo's 30px (44px on a phone, see the module).
 * The wire only reaches 52 of the 64 viewBox units, so the drawn globe is 43px
 * across. Picked from 36, 44, 52 and 64 side by side: at 36 (30px drawn, the
 * logo's own ink) the globe inside read as too small to make out.
 *
 * Meridians and parallels only — no landmasses. Made of the same lines and
 * curves as the rest of the hero, and costs no geo library on the homepage.
 *
 * The rotation is honest to the projection: a meridian spinning at a constant
 * rate projects to an ellipse whose rx traces R·|cos ωt|, so each one is the
 * same shrink-and-grow a quarter-period apart. The static `rx` attributes are
 * the reduced-motion fallback — without them, pausing the animation would stack
 * four identical circles.
 *
 * Since the travel page moved to a real globe, this wire is only the fallback.
 * Once the page has loaded and gone idle, miniGlobe.ts and its grid load and
 * draw that globe into a canvas, which fades in. Until then the slot is empty:
 * the wire showing first and then crossfading read as a loading skeleton. The
 * wire still gives the link its box, and the canvas sits absolutely in it, so
 * nothing beside it moves. The wire shows only if the globe fails to load, or
 * without JavaScript (Hero's inline script sets data-globe-js on <html>).
 *
 * It is also one end of the view transition into the travel page; see
 * globeHandoff.ts.
 *
 * Animating `rx` changes geometry, so every frame runs style, layout and paint.
 * The wire pauses while it is off screen: running, it cost about 80ms of main
 * thread a second, wherever the reader was on the homepage. That matters once
 * the globe is in only if the globe failed to load and the wire stayed.
 */
const MERIDIANS = [
  { rx: 26, delay: '0s' },
  { rx: 18, delay: '-3s' },
  { rx: 9, delay: '-6s' },
  { rx: 2, delay: '-9s' },
]

const WireframeGlobe = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wireRef = useRef<SVGSVGElement>(null)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [onScreen, setOnScreen] = useState(true)

  useEffect(() => {
    const el = wireRef.current
    if (!el) return
    const io = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting))
    io.observe(el)
    return () => io.disconnect()
  }, [])
  // Arriving back from the travel page, the globe is the end of a transition
  // and shows at once: a crossfade from the wire would play inside it.
  const [instant, setInstant] = useState(false)

  useEffect(() => {
    let cancelled = false
    let globe: MiniGlobe | null = null
    let loading = false
    let idle = 0
    /** A rotation handed back from the travel page, until the globe exists. */
    let handed: number | null = null
    let unland = () => {}

    // Still until the transition back has landed, so the icon lines up with
    // the travel globe's frozen snapshot as the two crossfade.
    const freeze = () => {
      if (!globe) return
      globe.hold(true)
      unland()
      unland = whenLanded(() => globe?.hold(false))
      // For checking the hand-off from outside, like the travel globe's.
      canvasRef.current?.setAttribute('data-start-lon', globe.lon().toFixed(2))
    }

    const start = () => {
      if (loading) return
      loading = true
      // From 52px a 1-degree cell is about a device pixel at 2x and the coasts
      // go lumpy, so the desktop size fetches the half-degree grid. A phone's
      // 44px still reads cleanly at a degree.
      const fine = (canvasRef.current?.clientWidth ?? 0) >= 52
      Promise.all([
        import('./miniGlobe'),
        fetch(fine ? '/geo/mini-globe-fine.json' : '/geo/mini-globe.json').then(r =>
          r.ok ? r.json() : Promise.reject(r.status)
        ),
      ])
        .then(([{ mountMiniGlobe }, data]) => {
          if (cancelled || !canvasRef.current) return
          globe = mountMiniGlobe(canvasRef.current, data, handed ?? undefined)
          if (!globe) {
            setFailed(true)
            if (handed !== null) globeDrawn()
            return
          }
          if (handed !== null) {
            freeze()
            setInstant(true)
          }
          setReady(true)
        })
        // The wire is a complete icon on its own; a failed load shows it, and
        // a transition waiting on the globe goes ahead with the wire.
        .catch(() => {
          if (cancelled) return
          setFailed(true)
          if (handed !== null) globeDrawn()
        })
    }

    const arrive = (lon: number) => {
      handed = lon
      if (globe) {
        globe.setLon(lon)
        freeze()
        globeDrawn()
      } else start()
    }

    const arrival = takeHandoff()
    if (arrival) arrive(arrival.lon)
    // Restored from the back-forward cache, the page doesn't hydrate again.
    const onHandoff = () => {
      const h = takeHandoff()
      if (h) arrive(h.lon)
    }
    window.addEventListener(GLOBE_HANDOFF, onHandoff)

    // Leaving for the travel page: hand over where the globe is now. Anywhere
    // else, or into a linked country, there is no globe to grow into.
    const onSwap = (e: Event) => {
      const { viewTransition: vt, activation } = e as SwapEvent
      if (!vt) return
      const url = activation?.entry?.url
      const to = url ? new URL(url) : null
      if (to && (to.pathname.replace(/\/$/, '') !== TRAVEL_PATH || to.searchParams.has('country'))) {
        vt.skipTransition()
        return
      }
      writeHandoff('travel', globe?.lon() ?? HOME_LON)
      // The site outlines anything focused, a clicked link included, and the
      // snapshot taken next would blow that 52px ring up to the globe's size.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    }
    window.addEventListener('pageswap', onSwap)

    // After load, not at hydration: the globe is decoration, and the hero's
    // logo and images get the network first. And only once the icon is on
    // screen, so a reader who never scrolls back up to it never fetches it.
    // A hand-off loads at once instead, since a transition is waiting on it.
    let idleDone = false
    let inView = false
    const maybeStart = () => {
      if (idleDone && inView) start()
    }
    const io = new IntersectionObserver(entries => {
      inView = entries[entries.length - 1].isIntersecting
      maybeStart()
    })
    const schedule = () => {
      const done = () => {
        idleDone = true
        maybeStart()
      }
      // Safari has no requestIdleCallback.
      idle =
        typeof requestIdleCallback === 'function'
          ? requestIdleCallback(done, { timeout: 2000 })
          : window.setTimeout(done, 200)
    }
    if (!arrival) {
      if (canvasRef.current) io.observe(canvasRef.current)
      if (document.readyState === 'complete') schedule()
      else window.addEventListener('load', schedule, { once: true })
    }

    return () => {
      cancelled = true
      io.disconnect()
      unland()
      window.removeEventListener('load', schedule)
      window.removeEventListener(GLOBE_HANDOFF, onHandoff)
      window.removeEventListener('pageswap', onSwap)
      if (typeof cancelIdleCallback === 'function') cancelIdleCallback(idle)
      else window.clearTimeout(idle)
      globe?.stop()
    }
  }, [])

  // The canvas is on screen before the browser paints again, so the held
  // transition can go.
  useLayoutEffect(() => {
    if (ready && instant) globeDrawn()
  }, [ready, instant])

  return (
    <>
      <svg
        ref={wireRef}
        className={`${styles.globe} ${failed ? styles.fallback : ''} ${instant ? styles.instant : ''} ${onScreen ? '' : styles.paused}`}
        viewBox='0 0 64 64'
        width='52'
        height='52'
        aria-hidden='true'
        focusable='false'
      >
        <g className={styles.wire}>
          <circle cx='32' cy='32' r='26' />

          {/* Parallels: equator, plus one either side at ~35°. */}
          <ellipse cx='32' cy='32' rx='26' ry='6.5' />
          <ellipse cx='32' cy='17.5' rx='21.3' ry='5.3' />
          <ellipse cx='32' cy='46.5' rx='21.3' ry='5.3' />

          {MERIDIANS.map(m => (
            <ellipse
              key={m.rx}
              className={styles.meridian}
              cx='32'
              cy='32'
              rx={m.rx}
              ry='26'
              style={{ animationDelay: m.delay }}
            />
          ))}
        </g>
      </svg>
      <canvas
        ref={canvasRef}
        className={`${styles.mini} ${ready ? styles.shown : ''} ${instant ? styles.instant : ''}`}
        aria-hidden='true'
      />
    </>
  )
}

export default WireframeGlobe
