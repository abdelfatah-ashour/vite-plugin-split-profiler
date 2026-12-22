import { stateInit } from './instrument.ts'

/**
 * Collector for the profile build, prepended to each client entry chunk. It
 * gives the session an id and sends a snapshot whenever the page is hidden or
 * unloaded. A later snapshot with the same id replaces the earlier one. It may
 * run after other modules have started recording: it reuses their global.
 *
 * It shares the chunk's top-level scope, where the app may have its own
 * `location`, `document`… that the minifier renames. So every browser global
 * is read through `globalThis`.
 *
 * In tests, `window.__SPLIT_PROFILE__.snapshot()` returns the same data, and
 * `recordSplitProfile(page)` from `@luffyts/vite-plugin-split-profiler/playwright` saves it.
 */
export function runtimeScript(endpoint: string, build: string): string {
  const url = JSON.stringify(endpoint)
  return [
    '(function(){',
    `var g=globalThis,s;${stateInit('s')}`,
    'var sid=Math.random().toString(36).slice(2)+Date.now().toString(36),last;',
    `s.build=${JSON.stringify(build)};`,
    's.snapshot=function(){return{v:1,sid:sid,build:s.build,page:g.location.pathname,',
    't:Math.round(g.performance.now()),ready:s.r,hits:Object.keys(s.h),init:Object.keys(s.e)}};',
    // visibilitychange and pagehide usually fire together: send only when something changed.
    's.flush=function(){try{var sig=JSON.stringify([s.r,s.h,s.e]);if(sig===last)return;last=sig;',
    'var b=JSON.stringify(s.snapshot()),n=g.navigator;',
    `if(!(n.sendBeacon&&n.sendBeacon(${url},b)))`,
    `g.fetch(${url},{method:"POST",body:b,keepalive:true}).catch(function(){})}catch(e){}};`,
    'g.addEventListener("visibilitychange",function(){g.document.visibilityState==="hidden"&&s.flush()});',
    'g.addEventListener("pagehide",s.flush);',
    '})();',
  ].join('')
}
