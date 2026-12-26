import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';
const projection = new URL('../assets/main/messageProjection-34osK-GY.js', import.meta.url);
const stream = new URL('../assets/main/streamManager-BnJEt7fS.js', import.meta.url);
const code = readFileSync(projection, 'utf8');
const streamCode = readFileSync(stream, 'utf8');

function section(source, from, to) {
  const start = source.indexOf(from)
  const end = source.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start, `Expected ${from} followed by ${to}`)
  return source.slice(start, end)
}

function setup({ selected = 'p::eyes', vision = true, result = 'A red triangle above a blue circle.', fail = null, text = 'OCR letters' } = {}) {
  let count = 0, ocr = 0, version = 1, request
  const cache = new Map()
  const services = {
    PreferenceService: { get: () => selected },
    CacheService: { get: k => cache.get(k), set: (k, v) => cache.set(k, v) },
    FileManager: { getById: async () => ({ ext: 'png' }), getVersion: async () => ({ mtime: version, size: 10 }) },
    AiService: { generateText: async r => { count++; request = r; if (fail) throw fail; return { text: result } } },
    FileProcessingService: { ocrImage: async () => { ocr++; return text } }
  }
  const model = { id: selected, name: 'Eyes', capabilities: vision ? ['vision'] : [], inputModalities: vision ? ['image'] : [] }
  const context = vm.createContext({
    Error, AbortController, Buffer, URL, exports: {},
    r: { n: { get: name => services[name] } },
    p: {
      u: id => typeof id === 'string' && id.includes('::'),
      d: id => { const [providerId, modelId] = id.split('::'); return { providerId, modelId } }
    },
    n: { t: { getByKey: () => model }, Kr: m => m.capabilities.includes('vision') || m.inputModalities?.includes('image'), Nr: m => m.capabilities.includes('vision') || m.inputModalities?.includes('image') },
    i: { At: part => part.providerMetadata?.cherry, kt: part => part.providerMetadata?.cherry },
    C: { a: async part => ({ ...part, url: 'data:image/png;base64,AQID', mediaType: 'image/png' }) },
    le: { a: async part => ({ ...part, url: 'data:image/png;base64,AQID', mediaType: 'image/png' }) },
    t: { t: { withContext: () => ({ warn() {}, error() {} }) } },
    l: { J: error => error?.name === 'AbortError', B: error => error?.name === 'AbortError' },
    u: { i: { IMAGE: 'image', AUDIO: 'audio', VIDEO: 'video', OTHER: 'other', DOCUMENT: 'document', TEXT: 'text' } },
    d: { h: [], d: ext => ({ png: 'image', mp3: 'audio', mp4: 'video', txt: 'text' })[ext] ?? 'other' },
    g: { Vt: 20000, Pt: 20000 },
    Xn: async (_kind, input) => input.bodies.map(() => 20000),
    Kn: () => undefined,
    Wn: (_value, index) => index,
    ce: { t: class { add(fn) { return fn() } } }
  })
  vm.runInContext(
    section(code, 'function surrogateSafeEnd(', 'var Un=') +
      ';Object.defineProperties(exports,{describeImageForNonVisionModel:{enumerable:true,get:()=>describeImageForNonVisionModel},getAgentImageTexts:{enumerable:true,get:()=>getAgentImageTexts},getRequestImageText:{enumerable:true,get:()=>getRequestImageText}});globalThis.prepareChatMessages = prepareChatMessages;', context
  )
  context.require_Application = context.r
  context.require_file = context.u
  context.require_file$1 = context.d
  context.require_ai_sdk_openai = context.l
  context.require_AgentSessionContextService = context.g
  context.logger$40 = { error() {} }
  context.require_messageProjection = {
    describeImageForNonVisionModel: context.exports.describeImageForNonVisionModel,
    getRequestImageText: context.exports.getRequestImageText,
    getAgentImageTexts: context.exports.getAgentImageTexts,
    On: async () => 'document text',
    kn: handle => 'No extractable text found in "' + handle + '"',
    jn: (_value, index) => index
  }
  vm.runInContext(section(streamCode, 'function textResult(e)', 'function readFileModelOutput(e)'), context)
  const input = [{ id: 'u', role: 'user', parts: [{ type: 'text', text: 'Describe the shapes.' }, { type: 'file', filename: 'scene.png', mediaType: 'image/png', url: 'file://scene.png', providerMetadata: { cherry: { fileEntryId: 'f' } } }] }]
  const attachments = [{ fileEntryId: 'f', handle: 'scene.png', displayName: 'scene.png' }]
  const prepare = async (native = false, signal, extra = {}) => context.prepareChatMessages(input, { attachments, nativeSupport: { image: native, pdf: false, audio: false, video: false }, isToolCapable: false, signal, ...extra })
  const read = (offset, files = attachments, imageTexts) => context.readFile$3({ filename: 'scene.png', offset, limit: 4000 }, { attachments: files, imageTexts })
  return { prepare, read, input, attachments, context, services, model, get count() { return count }, get ocr() { return ocr }, get request() { return request }, nextVersion() { version++ } }
}
test('configured Eyes describes a non-text image before the text LLM receives it', async () => {
  const s = setup(); const out = await s.prepare();
  assert.match(out[0].parts[1].text, /red triangle/);
  assert.equal(out[0].parts.some(p => p.type === 'file'), false);
  assert.equal(s.input[0].parts[1].type, 'file');
  assert.equal(s.request.uniqueModelId, 'p::eyes');
  assert.equal(s.request.disableTools, true);
  assert.equal(s.request.messages[0].content[0].image, 'data:image/png;base64,AQID');
  assert.equal(s.ocr, 0);
});
test('disabled Eyes preserves existing OCR', async () => {
  const s = setup({ selected: null }); const out = await s.prepare();
  assert.match(out[0].parts[1].text, /OCR letters/); assert.equal(s.count, 0);
});
test('native vision bypasses Eyes and preserves the original image', async () => {
  const s = setup(); const out = await s.prepare(true);
  assert.equal(out[0].parts[1].type, 'file'); assert.equal(s.count, 0); assert.equal(s.ocr, 0);
});
test('image descriptions are reused and invalidated when file content changes', async () => {
  const s = setup();
  const prepareRequest = () => s.prepare(false, undefined, {
    attachments: s.attachments.map(attachment => ({ ...attachment }))
  });
  await prepareRequest();
  await prepareRequest();
  assert.equal(s.count, 1);
  s.nextVersion();
  await prepareRequest();
  assert.equal(s.count, 2);
});
test('non-vision Eyes selection fails visibly instead of silently dropping the image', async () => {
  const s = setup({ vision: false }); await assert.rejects(s.prepare(), e => e.i18nKey === 'vision_proxy_failed'); assert.equal(s.count, 0);
});
test('empty vision output blocks the main request', async () => {
  const s = setup({ result: '  ' }); await assert.rejects(s.prepare(), e => e.i18nKey === 'vision_proxy_failed'); assert.equal(s.ocr, 0);
});
test('vision errors preserve settings ownership and do not fall back silently', async () => {
  const s = setup({ fail: new Error('provider failed') }); await assert.rejects(s.prepare(), e => e.i18nKey === 'vision_proxy_failed'); assert.equal(s.ocr, 0);
});
test('already cancelled requests do not invoke the vision provider', async () => {
  const s = setup(); const c = new AbortController(); c.abort(); await assert.rejects(s.prepare(false, c.signal)); assert.equal(s.count, 0);
});
test('cancellation during vision invocation propagates and does not cache output', async () => {
  const s = setup(); const c = new AbortController();
  s.services.AiService.generateText = async () => { c.abort(); return { text: 'late' }; };
  await assert.rejects(s.prepare(false, c.signal));
});
test('legacy images also use the selected Eyes model', async () => {
  const s = setup(); delete s.input[0].parts[1].providerMetadata; const out = await s.prepare();
  assert.match(out[0].parts[1].text, /red triangle/); assert.equal(s.count, 1);
});
test('read_file pages the same visual description instead of unrelated OCR text', async () => {
  const s = setup({ result: 'A'.repeat(12000) + ' END-OF-VISUAL-DESCRIPTION' });
  const out = await s.prepare(); const description = out[0].parts[1].text.split('Attached file "scene.png":\n')[1];
  const page = await s.read(10000);
  assert.ok(page.text.startsWith(description.slice(10000, 14000)));
  assert.match(page.text, /END-OF-VISUAL-DESCRIPTION/);
  assert.equal(s.ocr, 0); assert.equal(s.count, 1);
});
test('legacy descriptions respect inline caps and never promise an unavailable read_file handle', async () => {
  const s = setup({ result: 'Z'.repeat(12000) }); delete s.input[0].parts[1].providerMetadata;
  s.context.g.Vt = 8000;
  const out = await s.context.prepareChatMessages(s.input, { attachments: [], nativeSupport: { image: false }, isToolCapable: true });
  assert.ok(out[0].parts[1].text.length < 8200);
  assert.match(out[0].parts[1].text, /Truncated/);
  assert.doesNotMatch(out[0].parts[1].text, /call read_file/);
});
test('deleted Eyes model behaves like the disabled selector and uses OCR', async () => {
  const s = setup(); s.context.n.t.getByKey = () => { throw new Error('model deleted'); };
  const out = await s.prepare(); assert.match(out[0].parts[1].text, /OCR letters/); assert.equal(s.count, 0);
});
test('attachment worker allocation is awaited and retains the inline budget', async () => {
  const s = setup({ result: 'V'.repeat(12000) }); let called = false;
  s.context.runAttachmentWorker = async (kind, input) => { assert.equal(kind, 'allocate'); assert.equal(input.tokens, 42); called = true; await Promise.resolve(); return input.bodies.map(() => 700); };
  const out = await s.context.prepareChatMessages(s.input, { attachments: s.attachments, nativeSupport: { image: false }, isToolCapable: false, budget: { tokens: 42 } });
  assert.equal(called, true); assert.match(out[0].parts[1].text, /Truncated 700\//); assert.ok(out[0].parts[1].text.length < 850);
});
test('concurrent requests share one provider call and one caller can cancel', async () => {
  const s = setup();
  const cancelled = new AbortController();
  let start, finish, calls = 0;
  const started = new Promise(resolve => { start = resolve; });
  const reply = new Promise(resolve => { finish = resolve; });
  s.services.AiService.generateText = async () => { calls++; start(); return reply; };
  const first = s.prepare(false, cancelled.signal);
  const second = s.prepare();
  await started;
  await new Promise(resolve => setImmediate(resolve));
  cancelled.abort();
  finish({ text: 'shared description' });
  await assert.rejects(first, error => error.name === 'AbortError');
  assert.match((await second)[0].parts[1].text, /shared description/);
  assert.equal(calls, 1);
});
test('read_file keeps the inline vision description when settings and file version change', async () => {
  const s = setup({ result: 'A'.repeat(25000) });
  const [out] = await s.context.prepareChatMessages(s.input, { attachments: s.attachments, nativeSupport: { image: false }, isToolCapable: true });
  assert.match(out.parts[1].text, /call read_file/);
  s.services.PreferenceService.get = () => null;
  s.services.CacheService.get = () => undefined;
  s.nextVersion();
  s.services.FileManager.getById = async () => { throw new Error('image no longer available'); };
  const page = await s.read(20000);
  assert.equal(page.text, 'A'.repeat(4000));
  assert.equal(s.count, 1); assert.equal(s.ocr, 0);
});
test('agent pagination shares attachment text for the lifetime of its connection', async () => {
  const s = setup({ result: 'B'.repeat(25000) });
  const lifetime = new AbortController();
  assert.equal(s.context.getAgentImageTexts('session'), undefined);
  const imageTexts = s.context.getAgentImageTexts('session', lifetime.signal);
  const [out] = await s.context.prepareChatMessages(s.input, { attachments: s.attachments, imageTexts, nativeSupport: { image: false }, isToolCapable: true });
  assert.match(out.parts[1].text, /call read_file/);
  s.services.PreferenceService.get = () => null;
  const otherSnapshot = s.context.getAgentImageTexts('other', new AbortController().signal);
  assert.equal(otherSnapshot.size, 0);
  const toolAttachments = s.attachments.map(attachment => ({ ...attachment }));
  const page = await s.read(20000, toolAttachments, s.context.getAgentImageTexts('session'));
  assert.equal(page.text, 'B'.repeat(4000));
  lifetime.abort();
  assert.equal(s.context.getAgentImageTexts('session'), undefined);
});

const driver = readFileSync(new URL('../assets/main/ClaudeSdkConnection-Dw4xtUXt.js', import.meta.url), 'utf8')
test('Agent request forwards connection cancellation and snapshot to the real shared-router call site', async () => {
  const cancelled = new AbortController()
  cancelled.abort()
  const imageTexts = new Map()
  const context = vm.createContext({
    isImageFilePart: part => part.mediaType?.startsWith('image/'),
    a: { At: part => part.providerMetadata?.cherry, kt: part => part.providerMetadata?.cherry, Et: () => false, Dt: () => false },
    d: {
      g: () => [],
      En: () => [],
      Dn: async (_messages, ctx) => {
        assert.equal(ctx.imageTexts, imageTexts)
        ctx.signal?.throwIfAborted()
        throw new Error('signal was lost')
      }
    }
  })
  vm.runInContext(section(driver, 'async function toSdkUserMessage', 'function applySteerReminder') +
    section(driver, 'async function materializeUserContent', 'function appendAttachmentManifest'), context)
  const message = { id: 'm', data: { parts: [{ type: 'file', mediaType: 'image/png', providerMetadata: { cherry: { fileEntryId: 'f' } } }] } }
  await assert.rejects(context.toSdkUserMessage(message, undefined, false, {
    supportsImages: false, supportsAttachmentReads: true, signal: cancelled.signal, imageTexts
  }), error => error.name === 'AbortError')
  assert.match(driver, /imageTexts:this\.assistantFileToolsEnabled\?d\.getAgentImageTexts\(this\.input\.sessionId,this\.abortController\.signal\)/)
  assert.match(streamCode, /attachments:listAgentSessionAttachments\(n\.sessionId\),imageTexts:require_messageProjection\.getAgentImageTexts\(n\.sessionId\)/)
})

test('a fresh read_file lookup falls back to Eyes within the attachment allow-list', async () => {
  const s = setup()
  const page = await s.read(0)
  assert.match(page.text, /red triangle/)
  assert.equal(s.count, 1)
  assert.match((await s.read(0, [])).error, /No attached file/)
  assert.equal(s.count, 1)
})

test('native OpenAI Responses audio and unsupported audio preserve their original routing', async () => {
  const s = setup()
  const [message] = s.input
  s.context.C.a = async p => p
  message.parts[1] = { type: 'file', filename: 'speech.aac', mediaType: 'audio/aac', url: 'data:audio/aac;base64,AA==' }
  const supported = await s.prepare(false, undefined, { nativeSupport: { audio: true } })
  assert.equal(supported[0].parts[1].type, 'file')
  const restricted = await s.prepare(false, undefined, { nativeSupport: { audio: true, audioInputPolicy: 'openai-responses' } })
  assert.match(restricted[0].parts[1].text, /unsupported audio format/)
  const unsupported = await s.prepare(false, undefined, { nativeSupport: { audio: false } })
  assert.match(unsupported[0].parts[1].text, /this model does not accept audio/)
  assert.equal(s.count, 0)
})
