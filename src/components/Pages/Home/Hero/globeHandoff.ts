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
/** Fired once the transition that brought a hand-off has finished. */
export const GLOBE_LANDED = 'globe-landed'

const KEY = 'globe-handoff'

export type GlobeTarget = 'travel' | 'home'
export type Handoff = { lon: number; t: number; to: GlobeTarget }

type WithHandoff = Window & { __globeHandoff?: Handoff | null; __globeLanded?: boolean }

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

/** -180 to 180, the way both globes keep longitude. */
const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180

/**
 * The hand-off the inline script set aside on arrival, taken once. The script
 * has already checked it, age included, when it read it from storage; this
 * checks the shape again, since anything could have set the global.
 */
export const takeHandoff = (): Handoff | null => {
  const w = window as WithHandoff
  const h = w.__globeHandoff ?? null
  w.__globeHandoff = null
  if (!h || typeof h.lon !== 'number' || !Number.isFinite(h.lon)) return null
  if (typeof h.t !== 'number' || !Number.isFinite(h.t)) return null
  return { ...h, lon: wrapLon(h.lon) }
}

/**
 * Runs `then` once the transition that brought a hand-off has finished, or
 * straight away when none is running. Returns a function that cancels it.
 *
 * Each globe holds still for the length of the transition and starts turning
 * from here. The other page's globe is a snapshot taken at the click, frozen,
 * and for part of the transition the two are drawn over each other: if the
 * live one kept turning, the two would drift apart by a couple of degrees and
 * the crossfade would show a doubled, shifting globe. Still, the travel globe
 * also stops redrawing its whole SVG on every frame of the animation.
 */
export const whenLanded = (then: () => void) => {
  if ((window as WithHandoff).__globeLanded !== false) {
    then()
    return () => {}
  }
  const on = () => then()
  window.addEventListener(GLOBE_LANDED, on, { once: true })
  return () => window.removeEventListener(GLOBE_LANDED, on)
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
 *
 * `__globeLanded` is false from a hand-off until its transition finishes (see
 * whenLanded). Without `pagereveal` there is no cross-document transition to
 * wait for, and a timeout lets go regardless, so a globe can't stay frozen.
 */
export const handoffScript = (to: GlobeTarget) =>
  FRAME_LOG +
  `(function(){
var w=window,d=document.documentElement,T=${JSON.stringify(to)},linked=function(){return /[?&]country=/.test(location.search)};
function go(){d.setAttribute('data-globe-go','')}
function land(){if(w.__globeLanded===false){w.__globeLanded=true;dispatchEvent(new Event(${JSON.stringify(GLOBE_LANDED)}))}}
function wait(vt){w.__globeLanded=false;setTimeout(land,3000);if(vt)vt.finished.then(land,land)}
function take(){try{var s=sessionStorage.getItem(${JSON.stringify(KEY)});if(!s)return null;sessionStorage.removeItem(${JSON.stringify(KEY)});var h=JSON.parse(s),a=Date.now()-h.t;
if(!h||h.to!==T||typeof h.lon!=='number'||!isFinite(h.lon)||typeof h.t!=='number'||!(a>=0&&a<3000)||linked())return null;
h.lon=((h.lon+180)%360+360)%360-180;return h}catch(e){return null}}
addEventListener(${JSON.stringify(GLOBE_DRAWN)},go);
var h=document.prerendering?null:take();
if(h){w.__globeHandoff=h;setTimeout(go,1500);if('onpagereveal' in w)wait()}else go();
addEventListener('pagereveal',function(e){
var vt=e.viewTransition;
if(h){h=null;if(vt)vt.finished.then(land,land);else{go();land()}return}
if(!vt)return;
var b=take();
if(!b){if(linked())vt.skipTransition();return}
d.removeAttribute('data-globe-go');w.__globeHandoff=b;setTimeout(go,1500);wait(vt);
dispatchEvent(new Event(${JSON.stringify(GLOBE_HANDOFF)}));
});
})()`

/**
 * TEMPORARY, for PR 85 only: remove before merging. An opt-in frame log, for
 * a stutter that shows on one machine and not in any test here. Open a page
 * with #framelog to turn it on (#framelog-off to turn it off). After each
 * transition it counts frames per 100ms for 3 seconds and lists long frames
 * with the scripts in them, then shows that in the corner of the page.
 */
const FRAME_LOG = `(function(){try{
var K='framelog',h=location.hash;
if(h==='#framelog')localStorage.setItem(K,'1');if(h==='#framelog-off')localStorage.removeItem(K);
if(!localStorage.getItem(K))return}catch(e){return}
var t0=0,loafs=[];
try{new PerformanceObserver(function(l){l.getEntries().forEach(function(e){if(t0&&e.startTime>=t0)loafs.push(Math.round(e.startTime-t0)+'ms +'+Math.round(e.duration)+' '+e.scripts.map(function(s){return Math.round(s.duration)+' '+(s.invoker||'').slice(0,28)+' '+(s.sourceURL||'').split('/').pop().split('?')[0]}).join(', '))})}).observe({type:'long-animation-frame',buffered:true})}catch(e){}
function run(vt,how){t0=performance.now();loafs=[];var fin=null,b=[],last=t0,worst=[];
if(vt)vt.finished.then(function(){fin=Math.round(performance.now()-t0)});
var turn=[],pl=null;function f(now){var i=Math.floor((now-t0)/100);b[i]=(b[i]||0)+1;var L=window.__globeLon&&window.__globeLon();if(typeof L==='number'){if(pl!==null){var dl=Math.abs(((L-pl+540)%360)-180);turn[i]=(turn[i]||0)+dl}pl=L}var g=now-last;if(g>25)worst.push(Math.round(now-t0)+':'+Math.round(g));last=now;
if(now-t0<3000)requestAnimationFrame(f);else show()}
function show(){var o=[location.pathname+' '+how+(vt?' vt, landed '+fin+'ms':' no vt')+' '+innerWidth+'px dpr'+devicePixelRatio,
'frames per 100ms: '+Array.from({length:30},function(_,i){return b[i]||0}).join(' '),
'turn per 100ms, 1/100 deg: '+Array.from({length:30},function(_,i){return Math.round((turn[i]||0)*100)}).join(' '),'gaps >25ms (at:len): '+(worst.join(' ')||'none'),'long frames: '+(loafs.join(' | ')||'none')].join('\\n');
console.log('[framelog]\\n'+o);try{localStorage.setItem(K+'-last',o)}catch(e){}
var d=document.getElementById('framelog')||document.body.appendChild(document.createElement('pre'));d.id='framelog';
d.style.cssText='position:fixed;left:8px;bottom:8px;z-index:99999;margin:0;max-width:calc(100vw - 16px);white-space:pre-wrap;font:11px/1.4 ui-monospace,monospace;color:#ddd;background:rgba(0,0,0,.85);border:1px solid #444;padding:6px 8px;pointer-events:none';d.textContent=o}
requestAnimationFrame(f)}
addEventListener('pagereveal',function(e){var n=performance.getEntriesByType('navigation')[0];run(e.viewTransition,n&&n.activationStart>0?'prerendered':(n?n.type:''))});
})();`
