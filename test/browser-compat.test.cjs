'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes, webcrypto } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');

const source = readFileSync(path.join(__dirname, '../public/browser-compat.js'), 'utf8');

test('HTTP browser SHA-256 fallback matches native digest including block boundaries and buffer views', async () => {
  const context = { crypto: {}, navigator: {}, DOMException, EventTarget, Uint8Array, Uint32Array, ArrayBuffer, DataView };
  runInNewContext(source, context);
  const inputs = [Buffer.from(''), Buffer.from('abc'), Buffer.from('智能体设置 🔒')];
  for (const size of [1, 55, 56, 63, 64, 65, 119, 120, 128, 1024, 8193]) inputs.push(randomBytes(size));
  for (const input of inputs) {
    for (const algorithm of ['SHA-256', 'SHA-384', 'SHA-512']) {
      const digest = await context.crypto.subtle.digest({ name: algorithm }, input);
      assert.equal(Buffer.from(digest).toString('hex'), createHash(algorithm.toLowerCase().replace('-', '')).update(input).digest('hex'));
    }
  }
  const bytes = new Uint8Array([1, 2, 3, 4, 5]);
  const view = new DataView(bytes.buffer, 1, 3);
  assert.equal(Buffer.from(await context.crypto.subtle.digest('SHA-256', view)).toString('hex'), createHash('sha256').update(bytes.subarray(1, 4)).digest('hex'));
  await assert.rejects(context.crypto.subtle.digest('SHA-1', bytes), { name: 'NotSupportedError' });
  assert.deepEqual(Array.from(await context.navigator.mediaDevices.enumerateDevices()), []);
  await assert.rejects(context.navigator.mediaDevices.getUserMedia({ audio: true }), { name: 'NotAllowedError' });
});

test('native secure-context clipboard and cryptographic interfaces stay intact', () => {
  const clipboard = { writeText() {} };
  const context = { crypto: webcrypto, navigator: { clipboard, mediaDevices: {} } };
  runInNewContext(source, context);
  assert.equal(context.crypto.subtle, webcrypto.subtle);
  assert.equal(context.navigator.clipboard, clipboard);
});

function createFallbackPage({ trapped = true, execResult = true } = {}) {
  const calls = [];
  let copied = '';
  let activeElement;
  const dialog = {
    children: [],
    contains(node) { for (let current = node; current; current = current.parent) if (current === this) return true; return false; },
    append(node) { node.parent = this; this.children.push(node); }
  };
  const body = {
    children: [],
    append(node) { node.parent = this; this.children.push(node); }
  };
  const previous = {
    focus(options) { activeElement = this; calls.push(['previous.focus', options]); },
    closest(selector) { calls.push(['closest', selector]); return trapped ? dialog : null; }
  };
  activeElement = previous;
  const field = {
    value: '', style: {}, attributes: {}, parent: null,
    setAttribute(name, value) { this.attributes[name] = value; },
    focus(options) {
      calls.push(['field.focus', options, this.parent === dialog ? 'dialog' : 'body']);
      // A Radix-style focus trap immediately sends outside focus back to the
      // previous control; selecting the detached field then copies nothing.
      if (trapped && this.parent !== dialog) { activeElement = previous; copied = ''; }
      else { activeElement = this; copied = ''; }
    },
    select() { calls.push(['field.select']); if (activeElement === this) copied = this.value; },
    setSelectionRange(start, end) { calls.push(['field.setSelectionRange', start, end]); if (activeElement === this) copied = this.value.slice(start, end); },
    remove() {
      calls.push(['field.remove']);
      if (!this.parent) return;
      const index = this.parent.children.indexOf(this);
      if (index >= 0) this.parent.children.splice(index, 1);
      this.parent = null;
    }
  };
  const document = {
    body,
    createElement(tag) { calls.push(['createElement', tag]); return field; },
    execCommand(command) {
      calls.push(['execCommand', command, activeElement === field, copied]);
      return execResult;
    }
  };
  Object.defineProperty(document, 'activeElement', { get: () => activeElement });
  const context = { crypto: { subtle: {} }, navigator: {}, DOMException, EventTarget, document };
  runInNewContext(source, context);
  return { context, calls, previous, dialog, body, copied: () => copied };
}

test('HTTP clipboard fallback stays inside a Radix dialog so its selection is not stolen', async () => {
  const page = createFallbackPage({ trapped: true });
  const text = '模型 qwen3.8-flash';
  await page.context.navigator.clipboard.writeText(text);
  assert.equal(page.copied(), text, 'the selection must survive the focus trap');
  assert.equal(page.dialog.children.length, 0, 'temporary field is cleaned up');
  assert.equal(page.body.children.length, 0, 'temporary field never leaks into body');
  assert.equal(page.context.document.activeElement, page.previous, 'focus returns to the copy button');
  assert.ok(page.calls.some(([kind, selector]) => kind === 'closest' && /role="dialog"/.test(selector)));
  assert.ok(page.calls.some(([kind, , parent]) => kind === 'field.focus' && parent === 'dialog'));
});

test('HTTP clipboard fallback works outside dialogs and fails closed when copy is denied', async () => {
  const page = createFallbackPage({ trapped: false });
  await page.context.navigator.clipboard.writeText('model id');
  assert.equal(page.copied(), 'model id');
  assert.equal(page.context.document.activeElement, page.previous);
  assert.equal(page.body.children.length, 0);

  const denied = createFallbackPage({ trapped: true, execResult: false });
  await assert.rejects(denied.context.navigator.clipboard.writeText('secret'), { name: 'NotAllowedError' });
  assert.equal(denied.copied(), 'secret', 'copy was attempted from the selected field');
  assert.equal(denied.dialog.children.length, 0, 'temporary field is cleaned up on failure');
  assert.equal(denied.context.document.activeElement, denied.previous, 'focus returns after failure');
});
