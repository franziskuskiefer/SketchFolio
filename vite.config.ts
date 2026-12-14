import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

function patchExcalidraw(code: string): string | null {
  let result = code;
  let changed = false;

  const nestedTranslatePattern =
    /this\.setState\(\s*\(?([a-zA-Z_$][\w$]*)\)?\s*=>\s*\{([\s\S]{1,400}?)\bthis\.translateCanvas\((\{[\s\S]{1,500}?\})\);?\s*\}\)/g;
  if (nestedTranslatePattern.test(result)) {
    nestedTranslatePattern.lastIndex = 0;
    result = result.replace(
      nestedTranslatePattern,
      (_match, stateParam: string, preamble: string, payloadObj: string) =>
        `this.translateCanvas((${stateParam}) => {${preamble}return ${payloadObj};})`
    );
    changed = true;
  }

  const penModePinchPattern =
    /this\.state\.activeTool\.type\s*===\s*"freedraw"\s*&&\s*this\.state\.penMode\s*\?\s*1\s*:\s*([a-zA-Z_$][\w$]*\s*\/\s*[a-zA-Z_$][\w$]*\.initialDistance)/g;
  if (penModePinchPattern.test(result)) {
    penModePinchPattern.lastIndex = 0;
    result = result.replace(penModePinchPattern, (_match, ratioExpr: string) => ratioExpr);
    changed = true;
  }

  const imageDrawPattern =
    /([a-zA-Z_$][\w$]*)\.drawImage\(\s*([a-zA-Z_$][\w$]*)\s*,\s*([a-zA-Z_$][\w$]*)\s*,\s*([a-zA-Z_$][\w$]*)\s*,\s*([a-zA-Z_$][\w$]*)\s*,\s*([a-zA-Z_$][\w$]*)\s*,\s*0\s*,\s*0\s*,\s*([a-zA-Z_$][\w$]*)\.width\s*,\s*\7\.height\s*\)/g;
  if (imageDrawPattern.test(result)) {
    imageDrawPattern.lastIndex = 0;
    result = result.replace(
      imageDrawPattern,
      (match, ctxVar: string) =>
        `(${ctxVar}.imageSmoothingEnabled=!0,${ctxVar}.imageSmoothingQuality="high",${match})`
    );
    changed = true;
  }

  return changed ? result : null;
}

const excalidrawPatchPlugin = {
  name: 'patch-excalidraw',
  transform(code: string, id: string) {
    if (!id.includes('@excalidraw/excalidraw')) {
      return null;
    }
    const patched = patchExcalidraw(code);
    return patched ? { code: patched, map: null } : null;
  },
};

export default defineConfig(({mode}) => {
  const basePath = mode === 'production' ? (process.env.VITE_BASE_PATH ?? './') : '/';
  const manifestBase = basePath.startsWith('/') ? basePath : './';

  return {
    base: basePath,
    plugins: [
      react(),
      tailwindcss(),
      excalidrawPatchPlugin,
      VitePWA({
        registerType: 'prompt',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: manifestBase,
          name: 'SketchFolio — Visual Notes',
          short_name: 'SketchFolio',
          description:
            'Visual note-taking workspace powered by Excalidraw with notebooks and Google Drive storage.',
          theme_color: '#4F46E5',
          background_color: '#ffffff',
          display: 'standalone',
          start_url: manifestBase,
          scope: manifestBase,
          icons: [
            {
              src: 'pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,mjs,css,html,ico,png,svg,woff,woff2,pfb,ttf}'],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    optimizeDeps: {
      rolldownOptions: {
        plugins: [
          {
            name: 'patch-excalidraw-optimize',
            transform(code: string, id: string) {
              if (!id.includes('@excalidraw/excalidraw')) {
                return null;
              }
              const patched = patchExcalidraw(code);
              return patched ? { code: patched } : null;
            },
          },
        ],
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
