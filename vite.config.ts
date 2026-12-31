import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    base: process.env.VITE_BASE_PATH || '/',
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    worker: {
      format: 'es' as const,
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (id.includes('node_modules')) {
              if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) {
                return 'vendor-react';
              }
              if (id.includes('@monaco-editor') || id.includes('monaco-editor')) {
                return 'vendor-monaco';
              }
              if (id.includes('/d3') || id.includes('/internmap/') || id.includes('/delaunator/') || id.includes('/robust-predicates/')) {
                return 'vendor-d3';
              }
              if (id.includes('/motion') || id.includes('/framer-motion/')) {
                return 'vendor-motion';
              }
              if (id.includes('/lodash/') || id.includes('/zod/') || id.includes('/canvas-confetti/')) {
                return 'vendor-ffi';
              }
              if (id.includes('lucide-react')) {
                return 'vendor-icons';
              }
              return 'vendor-misc';
            }
            if (id.includes('/src/lang/examples/')) {
              return 'typelang-examples';
            }
            if (id.includes('/src/lang/stdlibDocs')) {
              return 'typelang-stdlib-docs';
            }
            if (
              id.includes('/src/lang/checker') ||
              id.includes('/src/lang/evaluator') ||
              id.includes('/src/lang/core_codegen_llvm') ||
              id.includes('/src/lang/llvm_interpreter') ||
              id.includes('/src/lang/codegen_js') ||
              id.includes('/src/lang/lsp')
            ) {
              return 'typelang-compiler';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
