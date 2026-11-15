import { definePlugin } from 'nitro'
import { registerModelResolver } from '../lib/model-resolver'

export default definePlugin(() => {
  registerModelResolver()
})
