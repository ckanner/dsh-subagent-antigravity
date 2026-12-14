import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import ToolsService from '@deepseek-ai/dsh-tools'
import * as pipeline from '@deepseek-ai/dsh-tools/pipeline'
import { isVolatile } from '@deepseek-ai/cosmokit'
import { Config, resolveConfig } from '../lib/index.js'

test('raw and volatile schema inputs share defaults, binding and validation', () => {
  const examples = [{}, { transport: 'acp', command: 'agy', disposeGraceMs: 2000 }, {
    transport: 'headless', command: '/tmp/CLI path', defaultCwd: '/tmp', presets: [],
    model: 'gemini-pro-orchestrator', effort: '', executionMode: 'plan', permissionMode: 'always-proceed',
    native: { version: 1, mode: 'swarm', maxObservedAgents: 3 }, sandbox: true, timeoutMs: 0, disposeGraceMs: 10,
  }]
  for (const raw of examples) {
    const expected = resolveConfig(raw)
    const config = Config(structuredClone(raw))
    assert.ok(isVolatile(config.transport))
    assert.deepEqual(resolveConfig(config), expected)
    assert.ok(isVolatile(config.transport))
  }
  for (const invalid of [{ transport: 'proxy' }, { native: {} }, { model: 'gemini-pro-orchestrator', effort: 'high' }, { disposeGraceMs: 30001 }]) {
    assert.throws(() => resolveConfig(invalid))
    assert.throws(() => resolveConfig(Config(invalid)))
  }
  assert.throws(() => resolveConfig({ transport: { get: () => 'acp' } }), /transport/)
})

test('Loader updates live config, scoped tools and authenticated defaults without restarting the plugin', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(TypertRegistry)
  ctx.provide('systemPrompt', { tools() {} })
  await ctx.plugin(ToolsService)
  if (pipeline.AgentToolRegistry) ctx.tools.setRoot(new pipeline.NativeToolRegistry())
  const agent = { id: 'a', ctx, session: { id: 'a' } }
  let command, preset = 'daily'
  ctx.provide('commands', { register(c) { command = c } })
  ctx.provide('workingDirectory', { get: () => process.cwd() })
  ctx.provide('agents', { list: () => [agent], get: id => id === agent.id ? agent : undefined })
  ctx.provide('agentPresets', { composedPreset: () => preset })
  await ctx.plugin(Loader, { baseUrl: import.meta.url })
  const id = await ctx.loader.create({ name: new URL('../lib/index.js', import.meta.url).href, config: {} })
  await ctx.loader.await()
  const fiber = ctx.loader.resolve(id).fiber
  const config = fiber.effectiveConfig
  const remote = ctx.antigravityAcp
  const stopped = []
  const stopOwner = remote.manager.stopOwner.bind(remote.manager)
  remote.manager.stopOwner = owner => { stopped.push(owner); return stopOwner(owner) }
  const defaults = () => remote.action(agent, { version: 2, action: 'defaults' })
  const currentTool = async () => {
    const step = pipeline.AgentToolRegistry ? undefined : await ctx.tools.resolve({ agent, signal: new AbortController().signal })
    return ctx.tools.get('subagent_antigravity', agent, step)
  }
  const update = async raw => {
    await ctx.loader.update(id, { config: raw })
    await ctx.loader.await()
    assert.equal(ctx.loader.resolve(id).fiber, fiber)
    assert.equal(fiber.effectiveConfig, config)
    assert.deepEqual(resolveConfig(config), resolveConfig(raw))
  }
  assert.equal((await defaults()).transport, 'acp')
  assert.equal(await currentTool(), undefined)
  await update({ transport: 'headless', command: 'other-agy', sandbox: true, native: { version: 1, mode: 'swarm' } })
  assert.equal((await defaults()).command, 'other-agy')
  assert.deepEqual(stopped, ['a'])
  assert.equal(JSON.parse((await command.handler({ agent, rawInput: '' })).text).transport, 'headless')
  const tool = await currentTool()
  assert.ok(tool)
  await assert.rejects(tool.execute({}, {}), /not enabled/)
  await assert.rejects(tool.execute({}, { agent: { ...agent } }), /not enabled/)
  preset = 'other'
  ctx.emit('agent-preset/selected', agent.id, preset)
  assert.equal(await currentTool(), undefined)
  await update({ transport: 'headless', presets: ['other'] })
  assert.equal(await currentTool(), tool)
  await update({ transport: 'headless', presets: [] })
  assert.equal(await currentTool(), undefined)
  await update({})
  assert.equal((await defaults()).transport, 'acp')
  await assert.rejects(tool.execute({}, { agent }), /not enabled/)
  await update({ transport: 'headless', presets: ['other'] })
  assert.equal(await currentTool(), tool)
  assert.deepEqual(stopped, ['a', 'a'])
  await ctx.loader.remove(id)
  await ctx.loader.await()
  assert.equal(await currentTool(), undefined)
  assert.equal(ctx.get('antigravityAcp'), undefined)
  await assert.rejects(defaults(), /disposed/)
  await assert.rejects(tool.execute({}, { agent }), /not enabled/)
})
