import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import {
  apply,
  expandVars,
  inject,
  name,
  parseMcpJson,
  registrationName,
  scopeTag,
  toRegistration,
  MAX_CONFIG_BYTES,
} from '../index.js'

const ROOT = 'E:/dshWorkspaceTemp/dsh-mcp-adapter'

test('parseMcpJson: stdio + http shapes, invalid JSON and empty objects', () => {
  const ok = parseMcpJson(JSON.stringify({
    mcpServers: {
      echo: { command: 'node', args: ['server.js', 1, null, 'x'], env: { A: '1', B: 2 }, cwd: 'sub' },
      web: { url: 'https://example.com/mcp', headers: { Authorization: 'Bearer t', n: 1 } },
      broken: {},
    },
  }))
  assert.ok(ok instanceof Map)
  assert.deepEqual(ok.get('echo'), {
    transport: 'stdio', command: 'node', args: ['server.js', 'x'], env: { A: '1' }, cwd: 'sub',
  })
  assert.deepEqual(ok.get('web'), {
    transport: 'streamable-http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer t' },
  })
  assert.deepEqual(ok.get('broken'), { invalid: 'neither "command" nor "url"' })

  assert.ok(parseMcpJson('{oops') instanceof Error)
  assert.ok(parseMcpJson('{"mcpServers":[]}') instanceof Error)
  assert.ok(parseMcpJson('{"x":1}') instanceof Error)
  assert.ok(parseMcpJson('{"mcpServers":null}') instanceof Error)
})

test('expandVars: plain and defaulted references, credential tokens left intact', () => {
  const env = { A: 'alpha', E: '', C: 'cred-${A}' }
  assert.equal(expandVars('${A}', env), 'alpha')
  assert.equal(expandVars('${MISSING:-fallback}', env), 'fallback')
  assert.equal(expandVars('${E:-fallback}', env), 'fallback')
  assert.equal(expandVars('${A:-fallback}', env), 'alpha')
  assert.equal(expandVars('${MISSING:-}', env), '')
  assert.equal(expandVars('${credential:MY_KEY}', env), '${credential:MY_KEY}')
  assert.equal(expandVars('${C}', env), 'cred-${A}')
  assert.throws(() => expandVars('${MISSING}', env), /environment variable "MISSING"/)
})

test('toRegistration: default cwd, relative cwd, vars expanded, env only declared', () => {
  const env = { HOME: 'C:/Users/x', TOKEN: 'secret', PATH: 'C:/bin' }
  const base = 'C:/projects/demo'
  const reg = toRegistration({
    transport: 'stdio', command: '${HOME}/bin/node', args: ['--flag=${TOKEN:-none}'],
    env: { API: '${TOKEN}', PLAIN: 'v' }, cwd: '',
  }, env, base)
  assert.equal(reg.cwd, path.resolve(base))
  assert.deepEqual(reg.env, { API: 'secret', PLAIN: 'v' })
  assert.equal(reg.command, 'C:/Users/x/bin/node')
  assert.deepEqual(reg.args, ['--flag=secret'])
  assert.equal(reg.toolLoading, 'on-demand')

  const rel = toRegistration({ transport: 'stdio', command: 'node', args: [], env: {}, cwd: 'tools' }, env, base)
  assert.equal(rel.cwd, path.resolve(base, 'tools'))
  const abs = toRegistration({ transport: 'stdio', command: 'node', args: [], env: {}, cwd: 'D:/abs' }, env, base)
  assert.equal(abs.cwd, path.resolve('D:/abs'))

  assert.throws(() => toRegistration({ transport: 'stdio', command: '${NOPE}', args: [], env: {}, cwd: '' }, env, base), /NOPE/)

  const http = toRegistration({ transport: 'streamable-http', url: '${BASE:-https://x.test/mcp}', headers: { A: '${TOKEN}' } }, env, base)
  assert.equal(http.url, 'https://x.test/mcp')
  assert.deepEqual(http.headers, { A: 'secret' })
  assert.equal('oauth' in http, false)
  assert.throws(() => toRegistration({ transport: 'streamable-http', url: 'not a url', headers: {} }, env, base), /not a valid URL/)
  assert.throws(() => toRegistration({ transport: 'streamable-http', url: 'file:///etc/x', headers: {} }, env, base), /unsupported URL protocol/)
})

test('registrationName: valid pattern, <=32 chars, distinct for distinct keys, cwd-scoped', () => {
  const pat = /^[A-Za-z0-9_-]{1,32}$/
  const cwd = 'C:/proj/a'
  for (const key of ['echo', 'my server!', 'a'.repeat(80), 'a'.repeat(80) + 'B', '!!!', 'x__y', key47()]) {
    const reg = registrationName(key, cwd)
    assert.match(reg, pat, `bad registration for ${JSON.stringify(key)}: ${reg}`)
  }
  const long = 'a'.repeat(80)
  assert.notEqual(registrationName(long + '1', cwd), registrationName(long + '2', cwd))
  assert.notEqual(registrationName('a b', cwd), registrationName('a_b', cwd))
  assert.notEqual(registrationName('echo', 'C:/proj/a'), registrationName('echo', 'C:/proj/b'))
  assert.equal(registrationName('echo', 'C:/P1'), registrationName('echo', 'c:/p1'))
  assert.equal(scopeTag(cwd).length, 8)
})

function key47() { return '/' + 'z'.repeat(40) }

test('locale files and package metadata stay in sync', async () => {
  const en = JSON.parse(await readFile(path.join(ROOT, 'locale', 'en.json'), 'utf8'))
  const zh = JSON.parse(await readFile(path.join(ROOT, 'locale', 'zh.json'), 'utf8'))
  assert.deepEqual(Object.keys(en.mcp_adapter).sort(), Object.keys(zh.mcp_adapter).sort())
  assert.match(en.mcp_adapter.enabled_one, /\{\{registration\}\}/)
  assert.match(zh.mcp_adapter.enabled_one, /\{\{registration\}\}/)
  const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.name, '@zanger/dsh-mcp-adapter')
  assert.ok(pkg.files.includes('index.js'))
  assert.equal(MAX_CONFIG_BYTES, 1024 * 1024)
  assert.deepEqual(inject, ['tools', 'mcpManager', 'workingDirectory'])
  assert.equal(name, 'dsh-mcp-adapter')
})

/** Fake Cordis ctx capturing the registered `mcp` tool and manager calls. */
function fakeContext(managers = {}) {
  const state = { tool: undefined, disposed: [] }
  const ctx = {
    workingDirectory: { get: () => '/ws/demo' },
    tools: { register(tool) { state.tool = tool } },
    mcpManager: {
      registerCalls: [], probeCalls: [], live: new Set(),
      register(regName, registration) {
        if (this.live.has(regName)) throw new Error(`already registered: ${regName}`)
        this.live.add(regName)
        this.registerCalls.push([regName, registration])
        return () => { this.live.delete(regName) }
      },
      async probe(regName) {
        this.probeCalls.push(regName)
        return { ok: true, stage: 'done', toolNames: ['echo'], truncated: false, durationMs: 5, ...managers.probe }
      },
    },
    effect(fn) { state.disposed.push(fn()) },
    state,
  }
  return ctx
}

async function call(ctx, args, signal = new AbortController().signal) {
  return ctx.state.tool.execute({ type: 'list', ...args }, { agent: { session: {} }, signal })
}

test('tool lifecycle: enable, search reuses enabled registration, disable, reload, list', async () => {
  const ctx = fakeContext()
  apply(ctx)
  const tool = ctx.state.tool
  assert.equal(tool.name, 'mcp')

  // No config yet in cwd (process.cwd()).
  const listed = await call(ctx, { type: 'list' }, undefined)
  assert.equal(listed.text, '.mcp.json not found in the current directory.')

  // Point cwd at the package root, which has no .mcp.json either: use a temp workspace.
  const ws = await import('node:fs/promises').then(fs => fs.mkdtemp(path.join(process.env.TEMP ?? '/tmp', 'mcp-adv-')))
  await import('node:fs/promises').then(fs => fs.writeFile(path.join(ws, '.mcp.json'), JSON.stringify({
    mcpServers: {
      echo: { command: process.execPath, args: ['-e', 'console.log("hi")'] },
      web: { url: 'https://example.com/mcp' },
      bad: {},
    },
  })))
  ctx.workingDirectory.get = () => ws

  const en = await call(ctx, { type: 'list' })
  assert.match(en.text, /Available servers in \.mcp\.json: echo, web, bad\./)

  const enabled = await call(ctx, { type: 'enable', name: 'echo' })
  const regName = registrationName('echo', ws)
  assert.ok(enabled.text.includes(`mcp__${regName}__load_tools`), enabled.text)
  assert.equal(ctx.mcpManager.live.has(regName), true)
  assert.equal(ctx.mcpManager.registerCalls.length, 1)
  const reg = ctx.mcpManager.registerCalls[0][1]
  assert.equal(reg.transport, 'stdio')
  assert.equal(reg.cwd, path.resolve(ws))

  // search on an already enabled server must not re-register (would throw "already registered")
  const searched = await call(ctx, { type: 'search', name: 'echo' })
  assert.match(searched.text, /probe: ok, 5ms/)
  assert.equal(ctx.mcpManager.registerCalls.length, 1)

  // search on a not-enabled server registers temporarily and withdraws after
  const searchedWeb = await call(ctx, { type: 'search', name: 'web' })
  assert.match(searchedWeb.text, /probe: ok/)
  const webReg = registrationName('web', ws)
  assert.equal(ctx.mcpManager.live.has(webReg), false)
  assert.equal(ctx.mcpManager.registerCalls.length, 2)

  // list reports live servers and reload too
  const listed2 = await call(ctx, { type: 'list' })
  assert.match(listed2.text, /Currently enabled servers: echo\./)
  const reloaded = await call(ctx, { type: 'reload' })
  assert.match(reloaded.text, /Re-read \.mcp\.json: echo\./)

  // re-enable replaces the old registration instead of leaking it
  const again = await call(ctx, { type: 'enable', name: 'echo' })
  assert.ok(again.text.includes(regName))
  assert.equal(ctx.mcpManager.live.has(regName), true)

  // invalid entries and missing names are reported, not thrown
  assert.match((await call(ctx, { type: 'enable', name: 'bad' })).text, /neither command nor url/)
  assert.match((await call(ctx, { type: 'enable', name: 'nope' })).text, /not declared in \.mcp\.json/)
  assert.match((await call(ctx, { type: 'search' })).text, /search requires a server name/)
  assert.match((await call(ctx, { type: 'disable', name: 'web' })).text, /not currently enabled/)

  // disable withdraws it
  const disabled = await call(ctx, { type: 'disable', name: 'echo' })
  assert.match(disabled.text, /disabled and its tools withdrawn/)
  assert.equal(ctx.mcpManager.live.has(regName), false)
  assert.equal(ctx.mcpManager.live.has(webReg), false)

  // plugin unload withdraws remaining servers
  await call(ctx, { type: 'enable', name: 'echo' })
  for (const disposer of ctx.state.disposed) disposer()
  assert.equal(ctx.mcpManager.live.has(regName), false)
})

test('search reuses an already-enabled registration even when probe throws', async () => {
  const ctx = fakeContext({ probe: { ok: false, stage: 'connect', message: 'boom', durationMs: 1 } })
  apply(ctx)
  const ws = await import('node:fs/promises').then(fs => fs.mkdtemp(path.join(process.env.TEMP ?? '/tmp', 'mcp-adv-')))
  await import('node:fs/promises').then(fs => fs.writeFile(path.join(ws, '.mcp.json'), JSON.stringify({
    mcpServers: { echo: { command: process.execPath, args: ['-e', '1'] } },
  })))
  ctx.workingDirectory.get = () => ws
  await call(ctx, { type: 'enable', name: 'echo' })
  const regName = registrationName('echo', ws)
  const before = ctx.mcpManager.registerCalls.length
  const res = await call(ctx, { type: 'search', name: 'echo' })
  assert.match(res.text, /probe failed: connect: boom/)
  assert.equal(ctx.mcpManager.registerCalls.length, before, 'search must not re-register an enabled server')
  assert.equal(ctx.mcpManager.live.has(regName), true)
})

test('concurrent enable calls are serialized and never double-register', async () => {
  const ctx = fakeContext()
  apply(ctx)
  const ws = await import('node:fs/promises').then(fs => fs.mkdtemp(path.join(process.env.TEMP ?? '/tmp', 'mcp-adv-')))
  await import('node:fs/promises').then(fs => fs.writeFile(path.join(ws, '.mcp.json'), JSON.stringify({
    mcpServers: { echo: { command: process.execPath, args: ['-e', '1'] } },
  })))
  ctx.workingDirectory.get = () => ws
  const [a, b] = await Promise.all([
    call(ctx, { type: 'enable', name: 'echo' }),
    call(ctx, { type: 'enable', name: 'echo' }),
  ])
  assert.match(a.text, /enabled/)
  assert.match(b.text, /enabled/)
  const regName = registrationName('echo', ws)
  assert.equal(ctx.mcpManager.live.has(regName), true)
  assert.equal(ctx.mcpManager.registerCalls.filter(([n]) => n === regName).length, 2)
})
