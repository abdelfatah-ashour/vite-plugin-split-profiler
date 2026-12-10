import { isAbsolute, relative } from 'node:path'
import { normalizePath } from 'vite'

/**
 * Stable key for a module: its path relative to the Vite root, plus its query.
 * The query stays because `route.tsx?tsr-split=component` or `App.vue?vue&type=script`
 * are separate modules from `route.tsx` and `App.vue`, often in other chunks.
 */
export function moduleKey(root: string, id: string): string {
  const queryAt = id.indexOf('?')
  const file = queryAt === -1 ? id : id.slice(0, queryAt)
  const query = queryAt === -1 ? '' : id.slice(queryAt)
  return (isAbsolute(file) ? normalizePath(relative(root, file)) : file) + query
}
