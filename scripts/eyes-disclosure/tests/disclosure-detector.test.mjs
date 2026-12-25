import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const codeBlockPath =
  process.env.CODEBLOCK_ASSET ?? path.join(packageRoot, 'assets', 'renderer', 'assets', 'CodeBlock-BS9YaoDo.js')
const parserPath =
  process.env.PARSER_ASSET ?? path.join(packageRoot, 'assets', 'renderer', 'assets', 'Parser-FeB4un0M.js')
const decodePath =
  process.env.DECODE_ASSET ?? path.join(packageRoot, 'assets', 'renderer', 'assets', 'decode-Ci7D6FZO.js')

async function loadTokenizer() {
  const directory = await mkdtemp(path.join(tmpdir(), 'cherry-disclosure-test-'))
  const parserName = path.basename(parserPath)
  const decodeName = path.basename(decodePath)
  const decodeSource = (await readFile(decodePath, 'utf8')).replace('import"./rolldown-runtime-C6Wizep-.js";', '')
  const parserSource = (await readFile(parserPath, 'utf8')).replace('import"./rolldown-runtime-C6Wizep-.js";', '')
  const testableParser = parserSource.includes('export{Parser as t,Tokenizer as CherryDisclosureTokenizer};')
    ? parserSource
    : parserSource.replace('export{Parser as t};', 'export{Parser as t,Tokenizer as CherryDisclosureTokenizer};')

  assert.ok(
    testableParser.includes('export{Parser as t,Tokenizer as CherryDisclosureTokenizer};'),
    'Tokenizer export anchor must occur exactly once'
  )
  await writeFile(path.join(directory, 'package.json'), '{"type":"module"}\n')
  await writeFile(path.join(directory, parserName), testableParser)
  await writeFile(path.join(directory, decodeName), decodeSource)

  const module = await import(`${pathToFileURL(path.join(directory, parserName)).href}?test=${Date.now()}`)
  return { Tokenizer: module.CherryDisclosureTokenizer, cleanup: () => rm(directory, { recursive: true, force: true }) }
}

function extractDetector(source, Tokenizer) {
  const start = source.indexOf('function isHtmlArtifact(')
  const end = source.indexOf('function isHtmlMetadataOnly(', start)
  assert.ok(start >= 0 && end > start, 'isHtmlArtifact function must exist in the renderer asset')

  const detectorSource = source.slice(start, end)
  const stripLeadingHtmlMetadata = (value) =>
    value.replace(/^(?:\s*(?:<!--[\s\S]*?-->|<!doctype[^>]*>|<\?[\s\S]*?\?>))*/i, '').trimStart()
  const factory = new Function(
    'stripLeadingHtmlMetadata',
    'Tokenizer',
    `return (${detectorSource})`
  )

  return factory(stripLeadingHtmlMetadata, Tokenizer)
}

const { Tokenizer, cleanup } = await loadTokenizer()
const isHtmlArtifact = extractDetector(await readFile(codeBlockPath, 'utf8'), Tokenizer)

test.after(async () => {
  await cleanup()
})

test('preserves native disclosure boundaries as Markdown HTML', () => {
  for (const value of [
    '<details><summary>Answer</summary>',
    '<div>Body</div>\n</details>',
    '<!-- lead -->\n<DETAILS open>\n<SUMMARY>Answer</SUMMARY>',
    '<details><summary>Outer</summary><details><summary>Inner</summary>'
  ]) {
    assert.equal(isHtmlArtifact({ value }), false, value)
  }
})

test('does not treat disclosure-like literal text as a boundary', () => {
  for (const value of [
    '<div><style>p { color: red; }</style><!-- <details> --><p>Card</p></div>',
    '<div title="<details>">Card</div>',
    "<div title='</summary>'>Card</div>",
    '<div><script>const tag = "</details>";</script><p>Card</p></div>',
    '<div><style>p::before { content: "<summary>"; }</style><p>Card</p></div>',
    '<div><textarea><details>Example</details></textarea></div>'
  ]) {
    assert.equal(isHtmlArtifact({ value }), true, value)
  }
})

test('retains existing SVG and ordinary HTML behavior', () => {
  assert.equal(isHtmlArtifact({ value: '<svg viewBox="0 0 10 10"></svg>' }), false)
  assert.equal(isHtmlArtifact({ value: '<div><p>Card</p></div>' }), true)
})
