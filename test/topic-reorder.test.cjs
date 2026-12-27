'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { patchRendererAsset } = require('../src/web-renderer.cjs');

// These are the exact official 2.2.12 renderer expressions that gate unpinned
// topic dragging. The rest of the renderer is represented by a parser-only
// harness: patchRendererAsset is a source transform, and vm.Script verifies
// that every replacement still leaves valid JavaScript.
const fixture = [
  '(function(){',
  'let Q={};let c=()=>[];let U=true,Er=true,Ur=true,Xn=[],X=new Set(),Z=new Map(),B=false;',
  'let [ue]=c(`chat.topics.sort`),[z]=c(`chat.default_model_id`);',
  'let pi=(0,Q.useCallback)(({group:e,item:t})=>!!(t.pinned||cn(e.id)||ue.by===`orderKey`||Xn.length>0),[Xn.length,ue.by]);',
  'let mi=(0,Q.useCallback)(({activeItem:e,overItem:t,sourceGroupId:n,targetGroupId:r})=>{if(e.pinned||t?.pinned||r===`topic:pinned`)return e.pinned===!0&&(!t||t.pinned===!0)&&n===`topic:pinned`&&r===`topic:pinned`;let i=an(r);return i?X.has(i):an(n)?U?r===`topic:assistant:unknown`?!e.assistantId:resolveAssistantIdForTopicGroup(r,Z)!==void 0:xr({...e,groupId:void 0})?.id===r:ue.by===`orderKey`?U?U&&r!==`topic:assistant:unknown`&&resolveAssistantIdForTopicGroup(r,Z)!==void 0:n===r:!1},[Z,U,xr,X,ue.by]);',
  'let _i=(0,Q.useCallback)(async e=>{if(e.type===`group`){}let t=e.sourceGroupId===hn,n=e.targetGroupId===hn,r=Y.find(t=>t.id===e.activeId);if(!r)return;if(t||n)return;if(r.pinned||(e.overType===`item`?Y.find(t=>t.id===e.overId):void 0)?.pinned)return;let i=an(e.sourceGroupId),a=an(e.targetGroupId);if(!i&&!a&&ue.by!==`orderKey`||a&&!X.has(a)||!a&&e.targetGroupId===`topic:assistant:unknown`&&!i||i&&!a&&!U&&xr({...r,groupId:void 0})?.id!==e.targetGroupId)return;let o=a||(i?null:void 0),s;if(a||!U)s=r.assistantId??null;else if(e.targetGroupId===`topic:assistant:unknown`){if(r.assistantId)return;s=null}else s=resolveAssistantIdForTopicGroup(e.targetGroupId,Z);if(s===void 0)return;let c=tn(e),l=rn(c),u=r.assistantId??null,d=r.groupId??null,f=s!==u,p=o!==void 0&&o!==d;Ln({payload:c,targetAssistantId:s,...o===void 0?{}:{targetGroupId:o}});try{await ne(e.activeId,{assistantId:f?s:void 0,...p?{groupId:o}:{},anchor:l})}catch(t){Ln(null),Bs.error(`Failed to reorder topic`,{err:t,topicId:e.activeId})}},[Z,nr,U,B,ne,$n,Xn,ft,qt,G,w,xr,X,Te,ue.by,Y]);',
  'let caps={dragCapabilities:{groups:Ur&&(U||Xn.length>0),items:Ur&&(ue.by===`orderKey`||Er||Xn.length>0),itemSameGroup:Ur&&(ue.by===`orderKey`||Er||Xn.length>0),itemOwnGroupHeaderNoop:Ur&&(U||Xn.length>0),itemCrossGroup:Ur&&(ue.by===`orderKey`&&U||Xn.length>0)}};',
  '})();'
].join('\n');

test('unpinned topics in assistant grouping become draggable under time sort and switch to manual order on drop', () => {
  const patched = patchRendererAsset(fixture);
  assert.match(patched, /\[ue,__cherryWebSetTopicSort\]=c\(`chat\.topics\.sort`\)/);
  assert.match(patched, /items:Ur&&\(ue\.by===`orderKey`\|\|U\|\|Er\|\|Xn\.length>0\),itemSameGroup:Ur&&\(ue\.by===`orderKey`\|\|U\|\|Er\|\|Xn\.length>0\)/);
  assert.match(patched, /\(t\.pinned\|\|cn\(e\.id\)\|\|U\|\|ue\.by===`orderKey`\|\|Xn\.length>0\),\[U,Xn\.length,ue\.by\]/);
  assert.match(patched, /:n===r:\(U&&n===r&&r!==`topic:assistant:unknown`\)\},/);
  assert.match(patched, /ue\.by!==`orderKey`&&!\(U&&e\.sourceGroupId===e\.targetGroupId&&e\.targetGroupId!==`topic:assistant:unknown`\)/);
  assert.match(patched, /if\(U&&!a&&ue\.by!==`orderKey`\)await __cherryWebSetTopicSort\(\{by:`orderKey`\}\);await ne\(/);
  assert.doesNotThrow(() => new vm.Script(patched));
});

test('topic reorder patch is idempotent and does not touch unrelated renderer assets', () => {
  const patched = patchRendererAsset(fixture);
  assert.equal(patchRendererAsset(patched), patched);
  assert.equal(patchRendererAsset('export const answer = 42;'), 'export const answer = 42;');
});

test('a changed official renderer with a partial reorder harness fails closed', () => {
  const partial = 'const x = {dragCapabilities:{groups:Ur&&(U||Xn.length>0),items:Ur&&(ue.by===`orderKey`||Er||Xn.length>0)}};';
  assert.throws(() => patchRendererAsset(partial), /topic reorder marker/);
});
