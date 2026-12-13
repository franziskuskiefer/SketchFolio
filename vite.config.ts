import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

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
  return {
    base: mode === 'production' ? (process.env.VITE_BASE_PATH ?? './') : '/',
    plugins: [
      react(),
      tailwindcss(),
      excalidrawPatchPlugin,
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
