import { defineNitroConfig } from 'nitro/config'

export default defineNitroConfig({
  // Hono clones Response objects while merging CORS headers. The optimized
  // response polyfill loses their non-enumerable status during that clone.
  features: { fastResponse: false },
  modules: ['workflow/nitro'],
  plugins: ['./src/plugins/register.ts'],
  routes: {
    '/**': './src/index.ts'
  }
})
