import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: '/u1-interlock-studio/',
  optimizeDeps: {
    exclude: ['manifold-3d'],
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
          jszip: ['jszip'],
        },
      },
    },
  },
})
