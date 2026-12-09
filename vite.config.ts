import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // PGlite embarque PostgreSQL en WebAssembly : Vite ne doit pas le pré-bundler.
  optimizeDeps: {
    exclude: ['@electric-sql/pglite'],
  },
})
