import { basename, resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { rendererCsp } from './src/shared/renderer-csp'

// Puts the CSP <meta> first in <head> of every html entry, so it covers every script
// after it. Dev is told apart by the dev server being present (ctx.server).
function rendererCspPlugin(): Plugin {
  return {
    name: 'argos-renderer-csp',
    transformIndexHtml(_html, ctx) {
      const content = rendererCsp({
        dev: ctx.server !== undefined,
        blobScripts: basename(ctx.filename) === 'companion.html'
      })
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content }, injectTo: 'head-prepend' }]
    }
  }
}

export default defineConfig({
  main: {
    build: {
      rolldownOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          // The ops MCP relay a terminal CLI starts under ELECTRON_RUN_AS_NODE: its own
          // bundle, so it never loads electron or the app (see ops-mcp-config-pure.ts).
          'ops-relay': resolve('src/main/ops-relay-main.ts'),
          // The companion's speech engine, a worker_threads script (companion-voice-engine.ts).
          // It imports only sherpa-onnx-node, so no shared chunk: packaged, it runs from
          // app.asar.unpacked beside the unpacked addon (package.json build.asarUnpack).
          'companion-voice-worker': resolve('src/main/companion-voice-worker.ts')
        }
      }
    }
  },
  preload: {},
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [react(), rendererCspPlugin()],
    build: {
      rolldownOptions: {
        input: {
          // Main window + quick-launcher overlay + approval toast auxiliary
          // windows (see src/main/overlay.ts, toast.ts).
          index: resolve('src/renderer/index.html'),
          overlay: resolve('src/renderer/overlay.html'),
          toast: resolve('src/renderer/toast.html'),
          // A chat popped out into its own window (src/main/chat-popout.ts).
          popout: resolve('src/renderer/popout.html'),
          // A server in a window of its own (src/main/server-window.ts).
          server: resolve('src/renderer/server.html'),
          // The desktop companion's pet and bubble windows, one page told apart by its
          // hash (src/main/companion-window.ts). Must stay free of markdown imports.
          companion: resolve('src/renderer/companion.html'),
          // Argos's summon window and mini orb, one page told apart by its hash
          // (src/main/assistant-window.ts). Must stay free of markdown imports.
          assistant: resolve('src/renderer/assistant.html')
        },
        output: {
          // The `index` entry's main chunk was ~1.7 MB before any splitting (measured
          // via a one-off rollup-plugin-visualizer pass, not kept — see NEXT_FIXES.md
          // item #6). Breakdown of what actually dominated it:
          //   - highlight.js (all bundled languages, via rehype-highlight): ~384 kB
          //   - the markdown parse/render stack (react-markdown, remark-gfm,
          //     micromark*, mdast*, hast*, unified, vfile, property-information,
          //     markdown-table, lowlight): ~450 kB combined
          //   - @xterm/xterm + addons: ~326 kB (already peeled off separately below —
          //     ChatTerminal, its sole consumer, is now React.lazy-loaded, see Chat.tsx)
          //   - the 8 secondary views (Planner/Usage/Agents/Rooms/Remote/Scheduled/
          //     Mcp/Projects + SprintBoard): ~265 kB combined, but each only needed once
          //     the user navigates there — also moved to React.lazy, see App.tsx.
          // Lazy-loading the views and ChatTerminal already lets Rollup split them into
          // their own on-demand chunks automatically. The markdown renderer is now only
          // reached from lazy views (OpsReportSheet, RemoteView), so its chunk can load on
          // demand. highlight.js is different: the diff view (ApprovalModal) and the file
          // editor are eager and import it directly. It gets a chunk of its own so that
          // pulling it in at first paint does not drag the whole markdown stack with it,
          // which is what sharing one chunk did.
          //
          // This only affects the `index` entry: overlay/toast/companion never import
          // Markdown or highlight.js, so `manualChunks` (keyed off module id) simply
          // never assigns any of their modules to these chunks for those builds.
          manualChunks(id) {
            if (/node_modules[\\/]highlight\.js[\\/]/.test(id)) return 'highlight'
            if (
              /node_modules[\\/](react-markdown|remark-gfm|rehype-highlight|lowlight|micromark|mdast-util-|hast-util-|unist-util-|unified|vfile|property-information|markdown-table|space-separated-tokens|comma-separated-tokens|zwitch|longest-streak|ccount|escape-string-regexp|trim-lines|bail|is-plain-obj|trough|devlop)/.test(
                id
              )
            ) {
              return 'markdown'
            }
            return undefined
          }
        }
      }
    }
  }
})
