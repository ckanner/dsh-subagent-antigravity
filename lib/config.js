import z from '@deepseek-ai/schemastery'
import { isVolatile } from '@deepseek-ai/cosmokit'
import { command, fields, integer, modelBinding, modelEffort, nativeOptions, text } from './input.js'
const defaultPresets=['daily','heavy','cordis']
export const Config=z.object({
  transport:z.union(['acp','headless']).default('acp').volatile(),
  command:z.string().volatile(),defaultCwd:z.string().volatile(),presets:z.array(z.string()).default(defaultPresets).volatile(),
  model:z.string().volatile(),effort:z.union(['','low','medium','high','xhigh']).volatile(),
  // Objects implicitly default to {}, which is not a native profile.
  native:z.object({version:z.const(1).required(),mode:z.union(['native','subagents','swarm']).required(),maxObservedAgents:z.number().min(1).max(8).step(1)}).default(undefined).volatile(),
  executionMode:z.union(['default','accept-edits','plan']).volatile(),permissionMode:z.union(['request-review','always-proceed']).volatile(),
  sandbox:z.boolean().volatile(),timeoutMs:z.number().min(0).volatile(),disposeGraceMs:z.number().min(10).volatile(),
})
export function resolveConfig(config={}) {
  fields(config,Object.keys(Config.dict),'plugin configuration')
  // Keep Loader-owned references live; snapshot once per operation. Direct
  // consumers may also supply ordinary JSON values without passing the schema.
  const raw=Object.fromEntries(Object.entries(config).map(([key,value])=>[key,isVolatile(value)?value.get():value]))
  const transport=raw.transport??'acp'
  if(!['acp','headless'].includes(transport))throw new Error('transport must be acp or headless')
  const presets=raw.presets??defaultPresets
  if(!Array.isArray(presets)||presets.some(p=>typeof p!=='string'||!p))throw new Error('presets must contain preset IDs')
  const permissionMode=raw.permissionMode??'request-review',executionMode=raw.executionMode??'default',sandbox=raw.sandbox??false
  if(!['request-review','always-proceed'].includes(permissionMode)||!['default','accept-edits','plan'].includes(executionMode)||typeof sandbox!=='boolean')throw new Error('invalid native execution, permission or sandbox setting')
  const native=nativeOptions(raw.native),model=raw.model??'gemini-4-hydrogen-high'
  return Object.freeze({transport,command:command(raw.command),...(raw.defaultCwd?{defaultCwd:text(raw.defaultCwd,'defaultCwd')}:{}),presets:Object.freeze([...presets]),
    ...modelBinding(model,raw.effort??modelEffort(model)),...(native===undefined?{}:{native}),permissionMode,executionMode,sandbox,
    timeoutMs:integer(raw.timeoutMs,'timeoutMs',600000,0),disposeGraceMs:integer(raw.disposeGraceMs,'disposeGraceMs',2000,10,30000)})
}
