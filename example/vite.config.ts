import { defineConfig } from 'vite'
import splitProfiler from '../src/index.ts'

export default defineConfig({
  plugins: [
    splitProfiler({
      autoPreloadHotChunks: true,
      // Low so the example gives advice after a few visits; keep the default (5) or higher in real apps.
      thresholds: { minSessions: 3 },
    }),
  ],
})
