import { defineNitroConfig } from 'nitro/config'

export default defineNitroConfig({
  modules: ['workflow/nitro'],
  plugins: ['./src/plugins/register.ts'],
  routes: {
    '/**': './src/index.ts'
  }
})
