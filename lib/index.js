import { Config, resolveConfig } from './config.js'
import * as pipeline from '@deepseek-ai/dsh-tools/pipeline'
import { DesktopTasks } from './desktop.js'
import { installAcpHost } from './acp/host.js'
export { Config, resolveConfig }
export const name='antigravity'
export const inject=['commands','workingDirectory']
const toolOutput={oneOf:[{type:'object',properties:{content:{type:'array',items:{type:'object',properties:{type:{type:'string',const:'text'},text:{type:'string'}},required:['type','text'],additionalProperties:false}}},required:['content'],additionalProperties:false},{type:'object',properties:{kind:{type:'string',const:'background'},jobId:{type:'string'}},required:['kind','jobId'],additionalProperties:false}]}
const summary=result=>JSON.stringify({invocationId:result.invocationId,status:result.status,session:result.session,output:result.output,failure:result.failure,cleanup:result.cleanup,providerWork:result.providerWork,native:result.native})
const nativeSchema={type:'object',additionalProperties:false,properties:{version:{type:'integer',const:1},mode:{type:'string',enum:['native','subagents','swarm']},maxObservedAgents:{type:'integer',enum:[1,2,3,4,5,6,7,8],description:'Stop when the observed total of unique child IDs exceeds this value, including verifier and monitor. Not a hard native concurrency limit.'}},required:['version','mode']}
const acpCommandSummary=value=>{
  const result={protocol:2}
  for(const key of ['id','transport','sourceCwd','cwd','branch','baseCommit','revision','status','connection','createdAt','updatedAt'])if(['string','number','boolean'].includes(typeof value[key]))result[key]=value[key]
  for(const [key,fields] of [['runtime',['executable','version','sha256','platform','architecture']],['knownWork',['tools','permissions','children','unknown']],['cleanup',['process','session']]])if(value[key])result[key]=Object.fromEntries(fields.filter(field=>['string','number','boolean'].includes(typeof value[key][field])).map(field=>[field,value[key][field]]))
  if(Array.isArray(value.sessions))result.sessions=value.sessions.map(acpCommandSummary)
  result.view='Open the Antigravity tab for prompts, permissions, sign-in and full session details.'
  return result
}

export function apply(ctx,rawConfig={}) {
  const getConfig=()=>resolveConfig(rawConfig)
  let transport=getConfig().transport
  if(typeof ctx.commands?.register!=='function'||typeof ctx.workingDirectory?.get!=='function'||typeof ctx.on!=='function')throw new Error('Antigravity requires DSH commands, workingDirectory and Agent lifecycle services')
  let tasks,refreshTools,disposed=false
  const getTasks=()=>{
    if(disposed)throw new Error('Antigravity plugin is disposed')
    return tasks??=new DesktopTasks({getConfig})
  }
  // The public Typert service is independent of logged slash commands. It also
  // exposes the selected transport so the desktop can retain explicit headless UI.
  if(typeof ctx.inject==='function')ctx.inject(['typert'],scope=>{installAcpHost(scope,()=>rawConfig)})
  else if(getConfig().transport==='acp')installAcpHost(ctx,()=>rawConfig)
  const owner=agent=>({owner:String(agent.session.id??agent.id),workspace:ctx.workingDirectory.get(agent.session)??agent.session.header?.cwd})
  const allowed=agent=>{
    if(disposed||!agent?.session)return false
    try{
      const config=getConfig()
      if(config.transport!=='headless')return false
      const agents=ctx.get?.('agents')
      if(agents?.get&&agents.get(agent.id)!==agent)return false
      const registry=ctx.get?.('agentPresets')
      const preset=registry?.composedPreset ? registry.composedPreset(agent.ctx) : agent.session.header?.agentPreset
      return config.presets.includes(preset)
    }catch{return false}
  }
  const tool={name:'subagent_antigravity',description:'Delegate a complete text task to the official Antigravity CLI using its native subscription. Choose native behavior, explicit subagents, or Swarm with native.version 1. An Orchestrator model uses empty effort; adjustable model slug and effort must match. Native collaboration completion covers the CLI invocation; child states and aggregate usage can remain unknown. Read the receipt; unknown results must not be replayed. Background jobs use job_output and job_kill. An exact sessionId resumes only a confirmed matching conversation.',
      parameters:{type:'object',additionalProperties:false,properties:{prompt:{type:'string'},label:{type:'string'},model:{type:'string'},effort:{type:'string',enum:['','low','medium','high','xhigh']},native:nativeSchema,sessionId:{type:'string'},toolPolicy:{type:'string',enum:['native','evidence-only']},timeoutMs:{type:'integer',description:'Total deadline in milliseconds; 0 is unlimited.'},outputSchema:{type:'object'},run_in_background:{type:'boolean'}},required:['prompt']},
      output:{schema:toolOutput,render:(_args,value)=>value.content??[{type:'text',text:'Antigravity background job '+value.jobId}]},
      async execute(args,execution){
        const agent=execution?.agent
        if(!allowed(agent))throw new Error('Antigravity is not enabled for the current committed preset')
        const {run_in_background,...call}=args
        const context=owner(agent)
        const run=async(signal,onProgress)=>{const active=getTasks();const started=await active.action(context,{version:1,action:'start',...call},{direct:false,signal,onProgress});return summary(await active.wait(context,started.invocationId))}
        if(run_in_background){
          const jobs=ctx.get?.('jobs')
          if(!jobs?.start)throw new Error('Background Antigravity delegation requires the DSH jobs service')
          const controller=new AbortController()
          const jobId=jobs.start({kind:'subagent',label:call.label??'Antigravity task',owner:String(agent.id),run:handle=>({cancel:()=>controller.abort(),done:run(controller.signal,t=>handle.append(t)).then(result=>({status:controller.signal.aborted?'killed':JSON.parse(result).status==='completed'?'completed':'failed',result}),error=>({status:'failed',result:error.message}))})})
          return {kind:'background',jobId}
        }
        return {content:[{type:'text',text:await run(execution?.signal)}]}
      }
  }
  // Agent-scoped visibility changed in 0.2.3. Both APIs register once per
  // plugin lifetime, and dispatch always checks the actual executing Agent.
  ctx.inject?.(['tools','agents'],scope=>{
    if(!pipeline.AgentToolRegistry){
      scope.tools.register(tool,{when:({agent})=>allowed(agent)})
      return
    }
    const registry=new pipeline.AgentToolRegistry()
    registry.register(tool)
    scope.tools.include(registry)
    const refresh=agent=>{if(agent)registry.set(agent,allowed(agent)?[tool.name]:[])}
    scope.on('agent/created',({agent})=>refresh(agent))
    scope.on('agent-preset/selected',id=>refresh(scope.agents.get(id)))
    scope.on('agent/disposed',({agent})=>registry.set(agent,[]))
    refreshTools=()=>scope.agents.list().forEach(refresh)
    scope.effect(()=>()=>{refreshTools=undefined})
    refreshTools()
  })
  // Loader scopes this notification to the owning fiber, not ctx.inject children.
  ctx.on('loader/volatile-update',()=>{
    refreshTools?.()
    const previous=transport
    transport=getConfig().transport
    // Switching away also removes the UI that controls live ACP processes.
    // Use the same owner shutdown as session-stop, without disposing Typert.
    if(previous!=='acp'||transport==='acp')return
    const service=ctx.get?.('antigravityAcp')
    if(!service)return
    for(const agent of ctx.get?.('agents')?.list()??[]){
      void service.stopOwner(agent.session.id).catch(error=>{
        ctx.get?.('logger')?.warn?.('Antigravity ACP transport cleanup failed: %s',error.message)
      })
    }
  })
  ctx.commands.register({name:'antigravity',description:'Open the Antigravity ACP view, inspect its runtime, or control an owned session. Prompts and sign-in stay in the authenticated view.',recordInput:false,input:{hint:'Open the Antigravity tab; optional version 2 action: doctor, connect, list, status, cancel'},async handler({rawInput,agent,signal}){
    try{
      if(disposed)throw new Error('Antigravity plugin is disposed')
      const config=getConfig()
      if(!rawInput?.trim())return {kind:'success',text:JSON.stringify({protocol:2,transport:config.transport,message:config.transport==='acp'?'Open the Antigravity tab for official sign-in, an isolated worktree, prompts and permission requests.':'Explicit headless delegation is enabled. The Antigravity tab uses legacy task controls.'})}
      let input
      try{input=JSON.parse(rawInput)}catch{throw new Error('Enter a version 2 control action; send prompts and official sign-in responses in the Antigravity tab')}
      if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Enter an Antigravity control action object')
      if(input.version===1){
        if(config.transport!=='headless')throw new Error('Legacy version 1 actions require explicit transport: headless. Use the Antigravity ACP tab.')
        return {kind:'success',text:JSON.stringify(await getTasks().action(owner(agent),input,{direct:true,signal}))}
      }
      if(input.version!==2||!['doctor','connect','list','status','cancel'].includes(input.action))throw new Error('Use the Antigravity tab for prompts, configuration, permissions and official sign-in; these values must not be sent through commands')
      const host=ctx.get?.('antigravityAcp')
      if(!host)throw new Error('The authenticated Antigravity ACP service is not ready in this DSH host')
      let result
      try{result=await host.action(agent,input,signal)}catch{throw new Error('The ACP control request was not confirmed. Open the Antigravity tab to inspect its diagnostic and original session; no prompt was replayed.')}
      return {kind:'success',text:JSON.stringify(acpCommandSummary(result))}
    }catch(error){return {kind:'error',text:error.message}}
  }})
  const cleanup=()=>{disposed=true;return tasks?.dispose()}
  if(typeof ctx.effect==='function')ctx.effect(()=>cleanup)
  else ctx.on('dispose',cleanup)
}
