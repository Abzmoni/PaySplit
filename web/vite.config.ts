import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// In development the API runs on :4000; in production Express serves this build, same origin.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://localhost:4000', changeOrigin: false } },
  },
})
