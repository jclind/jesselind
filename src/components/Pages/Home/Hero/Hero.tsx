import React, { useEffect } from 'react'
import styles from './Hero.module.scss'
import { ButtonLink } from '../../../Common/ButtonLink'
import WireframeGlobe from './WireframeGlobe'
import scssVars from '../../../../styles/_exports.module.scss'
import { TRAVEL_PATH, handoffScript } from './globeHandoff'
// Global, not a module: view-transition rules hang off <html>, and only the
// home page loads this file.
import './globeTransition.scss'

// Runs during parsing, so it decides before the first frame whether a
// transition back from the travel page waits for the icon's globe.
const HANDOFF_SCRIPT = handoffScript('home')
const GLOBE_JS_SCRIPT = `document.documentElement.setAttribute('data-globe-js','')`

// Chromium prerenders the travel page once the pointer has rested on the icon
// for 200ms, or on pointerdown ("moderate"). The click then activates a page
// that is already laid out and hydrated, so the transition starts without
// waiting on the network or on the island's chunks, which was most of the
// delay after a click. Safari and Firefox ignore the rules, and Chromium
// ignores them inside an iframe; those wait on the network as before. Warming
// the files on hover didn't help there: the HTML revalidates anyway, and in
// production the chunks are already cached for a year after the first visit.
//
// On a touch screen "moderate" also fires from Chrome's viewport heuristics,
// which would load the whole travel page for visitors who never tap the icon.
// Without a hovering pointer the rule is "conservative": prerender on
// pointerdown only. The rule goes in from a script, since only the client
// knows its pointer.
const SPECULATION_SCRIPT = `(function(){
var s=document.createElement('script');s.type='speculationrules';
var e=matchMedia('(hover: hover) and (pointer: fine)').matches?'moderate':'conservative';
s.textContent=JSON.stringify({prerender:[{where:{href_matches:${JSON.stringify(`${TRAVEL_PATH}{/}?`)}},eagerness:e}]});
document.head.appendChild(s)})()`

const Hero = () => {
  const handleClick = (e: any) => {
    e.preventDefault()
    const element = document.getElementById('projects')
    if (element) {
      element.scrollIntoView({ behavior: 'smooth' })
    }
  }

  // React/JS (in a useEffect)
  useEffect(() => {
    const pageHeight = document.documentElement.scrollHeight
    const heroHeight = document.getElementById('hero')?.clientHeight || 0
    const el = document.querySelector('.page-height-line') as HTMLElement
    const displacement =
      (parseFloat(scssVars.pageLineTopDisplacement) / 100) * heroHeight
    if (el) {
      el.style.height = `${pageHeight - displacement}px`
    }
  }, [])

  return (
    <div className={`${styles.hero}`} id='hero'>
      {/* Hides the wire fallback before first paint (WireframeGlobe.module.scss). */}
      <script dangerouslySetInnerHTML={{ __html: GLOBE_JS_SCRIPT }} />
      <script dangerouslySetInnerHTML={{ __html: HANDOFF_SCRIPT }} />
      <script dangerouslySetInnerHTML={{ __html: SPECULATION_SCRIPT }} />
      {/* <div className={styles.content}> */}
      <h1 className={`${styles.nav_link} nav_link`}>never final</h1>

      <a href='/contact' className={styles.overlapping_logo}>
        <img
          src='/images/jesselind_overlapping.webp'
          alt='Jesse Lind Logo'
          width={786}
          height={404}
          draggable='false'
          className={styles.logo}
        />
      </a>
      {/* </div> */}
      <div className={styles.lines}>
        <span className={styles.line1}></span>
        <span className={styles.line2}></span>
        <span className={styles.line3}></span>
        <span className={`${styles.line4} page-height-line`}></span>
        <div className={styles.arrows}>
          <span className={styles.v1}></span>
          <span className={styles.v2}></span>
          <span className={styles.v3}></span>
          <span className={styles.v4}></span>
          <span className={styles.v5}></span>
          <span className={styles.v6}></span>
        </div>
      </div>
      <div className={styles.links}>
        <a
          href='/files/notes'
          className={`${styles.notes} nav_link`}
          data-astro-prefetch='hover'
        >
          n<br />
          o<br /> t<br /> e<br />s
        </a>
        <a
          href='#projects'
          className={`${styles.projects} nav_link`}
          onClick={handleClick}
        >
          p<br />
          r<br /> o<br /> j<br /> e<br /> c<br /> t<br /> s
        </a>
        <a
          href={TRAVEL_PATH}
          className={styles.globe}
          aria-label='travel map'
          data-astro-prefetch='hover'
          // The same name as the travel page's globe, so the browser grows one
          // into the other across the navigation.
          style={{ viewTransitionName: 'travel-globe' }}
        >
          <WireframeGlobe />
        </a>
        <a
          href='/files/notes/mirai'
          className={`${styles.logo} nav_link`}
          data-astro-prefetch='viewport'
        >
          <img
            src='/images/jesselind_kanji_logo.webp'
            alt='jesse lind kanji logo'
            width={664}
            height={587}
            draggable='false'
          />
        </a>
      </div>

      {/* <div className={styles.mid_line}></div> */}
    </div>
  )
}

export default Hero
