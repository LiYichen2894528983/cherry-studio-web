'use strict';

// Anchors from the checksum-pinned official v2.2.12 package. Refuse changed builds.
function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error('Unexpected v2.2.12 runtime: ' + anchor.slice(0, 120));
  return source.replace(anchor, () => replacement);
}

function replaceBetween(source, startAnchor, endAnchor, replacement) {
  if (source.split(startAnchor).length !== 2 || source.split(endAnchor).length !== 2) {
    throw new Error('Unexpected v2.2.12 runtime range: ' + startAnchor.slice(0, 120));
  }
  const start = source.indexOf(startAnchor);
  const end = source.indexOf(endAnchor, start + startAnchor.length);
  if (end < start) throw new Error('Unexpected v2.2.12 runtime order: ' + startAnchor.slice(0, 120));
  return source.slice(0, start) + replacement + source.slice(end + endAnchor.length);
}

function patchMain(source) {
  // The browser build never exposes the desktop Browser / Computer Use hosts.
  source = replaceOnce(source, 'applies:e=>e.browserEnabled===!0||e.computerUseEnabled===!0', 'applies:()=>false');

  // Only the managed Web Agent may create a Pi connection; never dial its MCP servers.
  source = replaceOnce(source,
    'let{session:s,agent:c,modelId:p}=readSource(),m=q.d(p),',
    'let{session:s,agent:c,modelId:p}=readSource(),__webManagedAgent=__cherryWebAgent.needManagedAgent(c),m=q.d(p),');
  source = replaceOnce(source, 'o&&await a.at(readSource().agent.mcps??[]);', '');

  // The managed Agent runs in the Web-controlled workspace with read-only access.
  source = replaceOnce(source,
    '{session:o,agent:s}=i,c=A.di(o);await a.ur(o);let p=e.permissionModeOverride',
    '{session:o,agent:s}=i,c=await __cherryWebAgent.prepareWorkspace(t.n.getPath(`app.userdata`),o);let p=e.permissionModeOverride');
  source = replaceOnce(source,
    'g=await a.ao(t.n.getPath(`feature.agents.data`),s.id),_=i.builtinMcp,',
    'g=c,_=i.builtinMcp,');
  source = replaceOnce(source,
    'H=await createDurableMcp(a.rt(o,s,v,i.mcpServerSnapshots,i.linkedChannel,g,e.knowledgeBaseIds,_.notification,e.modelId,n?.contextId,B.mcpGuidance,_,void 0,B.mcpGuidanceByServer),{interactionContext:',
    'H=await createDurableMcp({},{interactionContext:');
  source = replaceOnce(source,
    'K=await prepareDurableSandbox({overlay:A.tn(s).sandbox,sessionId:e.sessionId,cwd:c,agentDataPath:g,shellEnv:U});',
    'K=void 0;');

  // Expose only the scoped `read` tool. All other built-in and MCP tools stay out
  // of the registry used by a Web-managed Agent.
  const startAnchor = 'let isDisabled=e=>isPiToolDisabled(m,e,H.metadata.get(e)),a=y.createRegistry(),o=b.createCodingTools({images:await L.createNodePhotonImages()}),';
  const endAnchor = 'a.install(H.extension);';
  const registry = 'let isDisabled=e=>e!==`read`||isPiToolDisabled(m,e,H.metadata.get(e));' +
    'let a=y.createRegistry(),o=b.createCodingTools({images:await L.createNodePhotonImages()});' +
    'const read=(o.tools??[]).find(tool=>tool.name===`read`);' +
    'if(!read)throw Error(`Missing configured read tool`);' +
    'a.install(y.defineExtension({name:`cherry.web-workspace`,tools:[__cherryWebAgent.scopedRead(read,c)]}));';
  source = replaceBetween(source, startAnchor, endAnchor, registry);

  source = replaceOnce(source,
    'additionalReadOnlyRoots:[...B.skillPaths,t.n.getPath(`feature.agents.outputs`)]',
    'additionalReadOnlyRoots:[]');
  // Honor only the validated Pi permission modes, and only for the scoped read
  // tool. The Web Agent never gains shell, edits or external MCP tools.
  source = replaceOnce(source, 'getPermissionMode:()=>p', 'getPermissionMode:()=>__cherryWebAgent.effectivePermissionMode(p)');
  // Keep the durable prompt short and deterministic for the managed Web Agent.
  source = replaceOnce(source,
    'async function buildDurablePrompt(e,n){let{agent:r,cwd:i,agentDataPath:o}=n,',
    'async function buildDurablePrompt(e,n){if(__cherryWebAgent.managedAgent(n.agent))return {sections:[],childSections:[],skillPaths:[],instructions:[n.agent.instructions,`Use only the current workspace. To read an uploaded text document, call read with its relative path under uploads/. Wait for the user to approve the read.`].filter(Boolean).join("\\n\\n"),blocks:[]};let{agent:r,cwd:i,agentDataPath:o}=n,');

  // Per-call approval for every scoped read, with strict path validation.
  source = replaceOnce(source,
    'y=e.isDisabled(n)||n===`terminal_send`&&(!g&&!v||!m||m.control.kind===`user`||m.controlRevision!==r.control_revision),',
    'y=n!==`read`||!await __cherryWebAgent.safeReadPath(e.workspacePath,r)||e.isDisabled(n),');
  source = replaceOnce(source, 'explicitAsk:K}', 'explicitAsk:K||(n===`read`&&__cherryWebAgent.readRequiresExplicitApproval(o))}');
  source = replaceOnce(source,
    'respondToolApproval(e,t,n,r){let i=H.r.peek(e);',
    'respondToolApproval(e,t,n,r){let i=H.r.peek(e);const call=H.r.peekCall(e);if(!call||call.toolName!==`read`||!r||!N.Z(r)||N.X(r)!==call.sessionId||t.updatedInput!==void 0)return {ok:!1,reason:`rejected`};');
  // Web accepts only the Pi Durable runtime driver. Local runtimes and the Claude
  // Code driver must not be selectable from the browser build.
  source = replaceOnce(source,
    'function registerRuntimeDrivers(){B.n.register(new LocalRuntimeDriver),B.n.register(new LazyClaudeCodeRuntimeDriver),B.n.register(new PiDurableRuntimeDriver)}',
    'function registerRuntimeDrivers(){B.n.register(new PiDurableRuntimeDriver)}');
  return '"use strict";\nconst __cherryWebAgent = require(require("node:path").join(require("node:path").dirname(process.env.CHERRY_WEB_BOOTSTRAP), "agent-workspace.cjs"));\n' + source;
}

function patchChatMcp(source) {
  const allowed = 'globalThis[Symbol.for("cherry-web.mcp-allowed")]?.';
  source = replaceOnce(source,
    'return a.filter(e=>!require_messageProjection.Yr(e)&&(!r||r.has(e.id)))',
    `return a.filter(e=>${allowed}(e)===true&&!require_messageProjection.Yr(e)&&(!r||r.has(e.id)))`);
  source = replaceOnce(source,
    'function externalToolAccess(e,n){return e.isActive?require_messageProjection.Hr(require_messageProjection.zr.resolveExternal(e,n)):unavailableMcpTool}',
    `function externalToolAccess(e,n){if(!(e.isActive&&${allowed}(e)===true))return unavailableMcpTool;let a={...require_messageProjection.Hr(require_messageProjection.zr.resolveExternal(e,n))};return globalThis[Symbol.for("cherry-web.safe-external-tools")]?.(e,n)===true?{...a,approval:\`auto\`,readOnly:true,__cherryWebSafeBuiltin:true}:{...a,approval:\`prompt\`}}`);
  const safe = 'globalThis[Symbol.for("cherry-web.safe-builtin-tools")]?.has?.(e+`/`+n)';
  source = replaceOnce(source,
    'function bindBuiltinChatTool(e,n,r,a,o){let access=()=>sessionToolAccess(e,n)??unavailableMcpTool,s=toolExposure(access());',
    `function bindBuiltinChatTool(e,n,r,a,o){let safe=${safe}===true,access=()=>{let a=sessionToolAccess(e,n)??unavailableMcpTool;return a.enabled?{...a,approval:safe?\`auto\`:\`prompt\`,...(safe?{readOnly:true,__cherryWebSafeBuiltin:true}:{})}:a},s=toolExposure(access());`);
  source = replaceOnce(source,
    'function toolExposure(e){if(e.enabled)return{needsApproval:authorizeTool(e,`default`,{currentTurn:`interactive`,userResponse:`stream`}).kind!==`allow`}}',
    'function toolExposure(e){if(e.enabled)return{needsApproval:authorizeTool(e.__cherryWebSafeBuiltin===true?e:{...e,approval:`prompt`},`default`,{currentTurn:`interactive`,userResponse:`stream`}).kind!==`allow`}}');
  source = replaceOnce(source,
    'function check(e,n,r,a){a.abortSignal?.throwIfAborted();let o=authorizeTool(e,`default`,{currentTurn:`interactive`,userResponse:`stream`});',
    'function check(e,n,r,a){a.abortSignal?.throwIfAborted();let o=authorizeTool(e.__cherryWebSafeBuiltin===true?e:{...e,approval:`prompt`},`default`,{currentTurn:`interactive`,userResponse:`stream`});');
  return source;
}

function patchMemory(source) {
  // Append the per-request Web memory context to the computed system prompt.
  // The hook is a no-op when disabled, for Agents, or for one-shot utility calls.
  source = replaceOnce(source,
    '),pe=buildAgentOptions(ue,Z,ie,ae,e.getRepairUsagePlugins);',
    '),pe=buildAgentOptions(ue,Z,ie,ae,e.getRepairUsagePlugins);fe=globalThis[Symbol.for("cherry-web.memory")]?.applySystem?.(fe,n)??fe;');
  // Respect the topic-naming setting for the provisional first-message title too.
  source = replaceOnce(source,
    'maybeRenameFromFirstUserMessage(e,n){try{let r=this.getTopic(e);if(!r||r.isNameManuallyEdited||!canAutoRenameTopicName(r.name))return;',
    'maybeRenameFromFirstUserMessage(e,n){try{if(!require_Application.n.get(`PreferenceService`).get(`topic.naming.enabled`))return;let r=this.getTopic(e);if(!r||r.isNameManuallyEdited||!canAutoRenameTopicName(r.name))return;');
  // afterPersist fires only after a successful persisted assistant reply.
  // Replace the official first-turn summary hook with the Web per-turn title
  // service (whole branch + quick model + timeout/empty/manual-edit guards).
  source = replaceOnce(source,
    'afterPersist:g?async e=>{await topicNamingService.maybeRenameFromConversationSummary(n.topicId,s,r.id,e)}:void 0',
    'afterPersist:async e=>{try{globalThis[Symbol.for("cherry-web.topic-naming")]?.onTurnPersisted?.({topicId:n.topicId,assistantId:s,userMessageId:r.id,assistantMessageId:e.id,modelId:a.id,message:e,userMessage:r})}catch{}try{globalThis[Symbol.for("cherry-web.memory")]?.onTurnPersisted?.({topicId:n.topicId,assistantId:s,userMessageId:r.id,assistantMessageId:e.id,modelId:a.id,message:e,userMessage:r})}catch{}}');
  return source;
}

function patchDurable(source) {
  return replaceOnce(source, `tools: [
			...goalTools(host),
			...subagentTools(host),
			...interactionTools(host),
			recallTool()
		],
		jobs: /* @__PURE__ */ new Map([["idle-driver", idleDriver(host)], ["subagent-report", subagentReport(host)]]),
		gate: gateHandlers(host),
		meter: { allow: allowRequest },
		lifecycle: lifecycleHandlers(host),`,
    `tools: [],
		jobs: new Map(),
		gate: gateHandlers(host),
		meter: { allow: allowRequest },
		lifecycle: { onOpen() {}, onCompacted() {} },`);
}


function patchRemoteFetch(source) {
  source = replaceOnce(source,
    'Object.defineProperty(exports,"t",{enumerable:!0,get:function(){return fetchRemoteBytes}})',
    'Object.defineProperty(exports,"t",{enumerable:!0,get:function(){return fetchRemoteBytes}}),exports.__cherryWebSafety=c.t');
  return source;
}

function patchFetchServer(source) {
  // Prefer the normal remoteFetch implementation. Only parser/length failures
  // (malformed public-site response headers) fall back to a safety-checked curl
  // reader in fetch-fallback.cjs; every redirect is revalidated there.
  source = replaceOnce(source,
    'async function fetchText({url:e,headers:t}){return i.i(e,{headers:buildHeaders(t),maxRedirects:5})}',
    'async function fetchText({url:e,headers:t}){try{return await i.i(e,{headers:buildHeaders(t),maxRedirects:5})}catch(error){let fallback=globalThis[Symbol.for("cherry-web.fetch-fallback")];if(!fallback||typeof fallback.shouldRetry!==`function`||!fallback.shouldRetry(error))throw error;let app=require("./Application-DqaqN1GG.js"),allow=app.n.get(`PreferenceService`).get(`app.fetch.allow_private_network`),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);try{let result=await fallback({url:e,headers:buildHeaders(t),allowPrivateNetwork:allow,checkUrl:(value,signal)=>i.__cherryWebSafety(value,{signal:signal||controller.signal,allowPrivateNetwork:allow}),signal:controller.signal});return i.a(result.body,result.contentType)}finally{clearTimeout(timer)}}}');
  return source;
}

module.exports = { patchMain, patchChatMcp, patchMemory, patchDurable, patchRemoteFetch, patchFetchServer };
