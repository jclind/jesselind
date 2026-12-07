/**
 * The hand-off between the home page's globe icon and the travel page's globe,
 * for the cross-document view transition that grows one into the other (see
 * globeTransition.scss here and in Travel/).
 *
 * The page being left writes its globe's rotation to sessionStorage in
 * `pageswap`, the last moment before the browser snapshots it. The page
 * arriving reads it back in an inline script while it parses, before its first
 * frame, and holds the transition's animations on their first frame until its
 * own globe has drawn at that rotation: CSS pauses them for as long as <html>
 * lacks data-globe-go.
 *
 * The hold is what keeps the turn continuous. The travel globe's server render
 * is always at HOME, and only the hydrated island can redraw it at another
 * rotation; the icon on a fresh home page has no globe at all until its chunk
 * loads. Without the hold the transition would open on the wrong rotation and
 * jump. While held, the old page's frozen snapshot is what shows, so it reads
 * as the navigation still loading rather than as a blank frame, and a timeout
 * lets go regardless.
 */

/** Where the icon goes, and the only page that takes part in the transition. */
export const TRAVEL_PATH = '/files/travel'

/** Both globes' resting longitude: the North Atlantic. */
export const HOME_LON = -38

/** The event a page's globe fires once it has drawn at the handed-off rotation. */
export const GLOBE_DRAWN = 'globe-drawn'
/** Fired when a page restored from the back-forward cache is handed a rotation. */
export const GLOBE_HANDOFF = 'globe-handoff'

const KEY = 'globe-handoff'

export type GlobeTarget = 'travel' | 'home'
export type Handoff = { lon: number; t: number; to: GlobeTarget }

type WithHandoff = Window & { __globeHandoff?: Handoff | null }

/** The part of a view transition this file uses; the repo's TypeScript has no DOM type for it. */
type PageTransition = { skipTransition: () => void }

/** `pageswap`, with the parts TypeScript's DOM types don't have yet. */
export type SwapEvent = Event & {
  viewTransition?: PageTransition | null
  activation?: { entry?: { url?: string } | null } | null
}

export const writeHandoff = (to: GlobeTarget, lon: number) => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ lon, t: Date.now(), to }))
  } catch {
    // Storage can be off; the transition then opens on HOME, which is all.
  }
}

/** The hand-off the inline script set aside on arrival, taken once. */
export const takeHandoff = (): Handoff | null => {
  const w = window as WithHandoff
  const h = w.__globeHandoff ?? null
  w.__globeHandoff = null
  return h
}

/** Says the globe has drawn, which ends the hold. */
export const globeDrawn = () => window.dispatchEvent(new Event(GLOBE_DRAWN))

/**
 * The arriving page's inline script, run during parsing. A hand-off counts
 * only when it is for this page, under 3 seconds old (a navigation that
 * started a transition and then went elsewhere leaves one behind), and the
 * travel page isn't opening on a linked country, which keeps its own flight.
 * A page restored from the back-forward cache doesn't parse again, so
 * `pagereveal` takes the hand-off there and tells the mounted globe. A
 * prerendered page parses before the click has written anything, so it waits
 * for `pagereveal` the same way.
 */
export const handoffScript = (to: GlobeTarget) =>
  `(function(){
var d=document.documentElement,T=${JSON.stringify(to)},linked=function(){return /[?&]country=/.test(location.search)};
function go(){d.setAttribute('data-globe-go','')}
function take(){try{var s=sessionStorage.getItem(${JSON.stringify(KEY)});if(!s)return null;sessionStorage.removeItem(${JSON.stringify(KEY)});var h=JSON.parse(s);return h.to===T&&Date.now()-h.t<3000&&!linked()?h:null}catch(e){return null}}
addEventListener(${JSON.stringify(GLOBE_DRAWN)},go);
var h=document.prerendering?null:take();
if(h){window.__globeHandoff=h;setTimeout(go,1500)}else go();
addEventListener('pagereveal',function(e){
var vt=e.viewTransition;
if(h){h=null;if(!vt)go();return}
if(!vt)return;
var b=take();
if(!b){if(linked())vt.skipTransition();return}
d.removeAttribute('data-globe-go');window.__globeHandoff=b;setTimeout(go,1500);
dispatchEvent(new Event(${JSON.stringify(GLOBE_HANDOFF)}));
});
})()`
