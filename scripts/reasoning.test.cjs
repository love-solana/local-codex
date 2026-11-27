const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const { test } = require('node:test')
const ts = require('typescript')

function load(relative) {
  const file = path.resolve(__dirname, '..', relative)
  const mod = { exports: {} }
  const nativeRequire = createRequire(file)
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 } }).outputText
  new Function('require', 'module', 'exports', source)((id) => id.endsWith('/model-recovery') ? { recoveringModel: (model) => model } : id.startsWith('.') ? load(path.relative(path.resolve(__dirname, '..'), path.resolve(path.dirname(file), id + '.ts'))) : nativeRequire(id), mod, mod.exports)
  return mod.exports
}
const { reasoningConfig, selectedEffort } = load('src/shared/reasoning.ts')
const { reasoningOptions, withReasoning } = load('agent/src/lib/reasoning.ts')
const agentRequire = createRequire(path.resolve(__dirname, '../agent/package.json'))

test('durable workflow round trip keeps effort on every model call', async () => {
  const { ProviderModel, MODEL_RESOLVER } = load('agent/workflows/model.ts')
  const { WORKFLOW_SERIALIZE, WORKFLOW_DESERIALIZE } = agentRequire('@workflow/serde')
  const calls = []
  globalThis[MODEL_RESOLVER] = async () => ({ doGenerate: async (options) => { calls.push(options); return { content: [] } }, doStream: async (options) => { calls.push(options); return { stream: new ReadableStream({ start(controller) { controller.close() } }) } } })
  try {
    const model = new ProviderModel('saved-provider', 'custom', 'openai-compatible', 'request', 0, { mode: 'effort', efforts: ['medium', 'max'] }, 'max')
    const restored = ProviderModel[WORKFLOW_DESERIALIZE](JSON.parse(JSON.stringify(ProviderModel[WORKFLOW_SERIALIZE](model))))
    await restored.doGenerate({ prompt: [] })
    await restored.doStream({ prompt: [] })
    assert.equal(calls.length, 2)
    for (const call of calls) assert.deepEqual(call.providerOptions, { 'openai-compatible': { reasoningEffort: 'max' } })
  } finally { delete globalThis[MODEL_RESOLVER] }
})

test('model levels, arbitrary advertised levels and unsupported/default choices', () => {
  assert.deepEqual(reasoningConfig('google', 'gemini-3.5-flash').efforts, ['minimal', 'low', 'medium', 'high'])
  assert.equal(reasoningConfig('google', 'gemini-2.5-pro').mode, 'budget')
  assert.equal(reasoningConfig('google', 'gemini-2.0-flash'), undefined)
  assert.equal(reasoningConfig('openai', 'gpt-4o'), undefined)
  assert.deepEqual(reasoningConfig('ollama', 'qwen3.8-flash-next-iq3_xxs').efforts, ['low', 'medium', 'high'])
  assert.deepEqual(reasoningConfig('openai-compatible', 'unreported-model').efforts, ['low', 'medium', 'high'])
  assert.equal(reasoningConfig('openai-compatible', 'non-thinking', undefined, false), undefined)
  const custom = reasoningConfig('openai-compatible', 'custom', ['medium', 'max'])
  assert.deepEqual(custom.efforts, ['medium', 'max'])
  assert.equal(selectedEffort(custom, 'high'), undefined)
  assert.deepEqual(reasoningOptions('openai-compatible', 'custom', custom), {})
})

for (const [kind, modelId, effort, expected] of [
  ['google', 'gemini-3.5-flash', undefined, { generationConfig: { thinkingConfig: { includeThoughts: true } } }],
  ['google', 'gemini-3.5-flash', 'medium', { generationConfig: { thinkingConfig: { thinkingLevel: 'medium', includeThoughts: true } } }],
  ['google', 'gemini-2.5-pro', 'high', { generationConfig: { thinkingConfig: { thinkingBudget: 32768, includeThoughts: true } } }],
  ['openai', 'gpt-6.1', 'max', { reasoning: { effort: 'max', summary: 'detailed' } }],
  ['openai-compatible', 'custom', 'max', { reasoning_effort: 'max' }],
  ['ollama', 'qwen3', 'high', { reasoning_effort: 'high' }],
  ['openrouter', 'custom', 'max', { reasoning: { effort: 'max' } }]
]) {
  test(`${kind} ${modelId}: generate and stream send native request fields`, async () => {
    const bodies = []
    const settings = { apiKey: 'test', baseURL: 'https://example.invalid/v1', fetch: async (_url, init) => {
      bodies.push(JSON.parse(init.body))
      throw new Error('Captured request')
    } }
    const raw = kind === 'google' ? agentRequire('@ai-sdk/google').createGoogleGenerativeAI(settings)(modelId)
      : kind === 'openai' ? agentRequire('@ai-sdk/openai').createOpenAI(settings)(modelId)
        : agentRequire('@ai-sdk/openai-compatible').createOpenAICompatible({ ...settings, name: kind })(modelId)
    const config = reasoningConfig(kind, modelId, kind === 'openai-compatible' || kind === 'openrouter' ? ['medium', 'max'] : undefined)
    const model = withReasoning(raw, reasoningOptions(kind, modelId, config, effort))
    for (const method of ['doGenerate', 'doStream']) {
      await assert.rejects(() => model[method]({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }] }), /Captured request/)
      const body = bodies.at(-1)
      for (const [key, value] of Object.entries(expected)) assert.deepEqual(body[key], value)
    }
    assert.equal(bodies.length, 2)
  })
}
