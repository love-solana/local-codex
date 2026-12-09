import { definePlugin } from 'nitro'
import { registerModelResolver } from '../lib/model-resolver'
import { closeMcpConnections } from '../lib/mcp'

export default definePlugin(nitro => {
  registerModelResolver()
  nitro.hooks.hook('close',closeMcpConnections)
})
