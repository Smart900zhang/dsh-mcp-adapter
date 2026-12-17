/**
 * @zanger/dsh-mcp-adapter — Claude Code / CodeBuddy style .mcp.json adapter for the DSH MCP manager.
 *
 * Registers one proxy tool `mcp` that reads `<session cwd>/.mcp.json`, and
 * registers/unregisters its servers with `ctx.mcpManager` on demand, always with
 * `toolLoading: 'on-demand'` so a server's tools mount lazily under
 * `mcp__<server>__` with a catalog and a `load_tools` loader.
 *
 * Function plugin (named exports, no default export).
 * @module
 */

import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'dsh-mcp-adapter'

/** Host services this plugin consumes. */
export const inject = ['tools', 'mcpManager', 'workingDirectory']

/** Standard environment entries a stdio MCP child receives beyond its declared env. */
const STD_ENV_KEYS = [
  'PATH', 'PATHEXT', 'COMSPEC', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'TEMP', 'TMP',
]

/** Secret-like key fragments never inherited from the harness environment. */
const SECRET_RE = /key|secret|token|password|credential|auth|passwd|pwd/i

/** Locale tables exported by this package. */
const localeTables = {
  en: (await import('./locale/en.json', { with: { type: 'json' } })).default,
  zh: (await import('./locale/zh.json', { with: { type: 'json' } })).default,
}

/** Pick the best locale table for an agent's preferred language. */
function tableFor(agent) {
  const preferred = typeof agent?.profile?.locale === 'string' ? agent.profile.locale.toLowerCase() : undefined
  if (preferred !== undefined) {
    for (const key of Object.keys(localeTables)) {
      if (preferred === key || preferred.startsWith(`${key}-`)) return localeTables[key] ?? localeTables.en
    }
  }
  return localeTables.en ?? localeTables.zh ?? {}
}

/** Fill `{{placeholder}}` slots of a locale line. */
function line(table, key, slots = {}) {
  const raw = table.mcp_adapter?.[key] ?? key
  return Object.entries(slots).reduce(
    (text, [name, value]) => text.split(`{{${name}}}`).join(value),
    raw,
  )
}

/** Short stable suffix for a path, keeping server namespaces distinct across projects. */
function scopeTag(cwd) {
  return createHash('sha256').update(process.platform === 'win32' ? cwd.toLowerCase() : cwd).digest('hex').slice(0, 8)
}

/**
 * Parse a `.mcp.json` document into `name → entry` pairs.
 * Accepts the Claude Code shapes: `{ command, args?, env?, cwd? }` (stdio),
 * `{ url, headers? }` (streamable-http). Entries with neither field parse as invalid.
 * @returns the parsed entries, or an Error describing why the file is unusable.
 */
export function parseMcpJson(text) {
  let doc
  try {
    doc = JSON.parse(text)
  } catch (error) {
    return new Error(`invalid JSON (${error instanceof Error ? error.message : String(error)})`)
  }
  const servers = doc?.mcpServers
  if (servers === undefined || servers === null || typeof servers !== 'object' || Array.isArray(servers)) {
    return new Error('no "mcpServers" object')
  }
  const parsed = new Map()
  for (const [name, raw] of Object.entries(servers)) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
    const entry = raw
    const hasCommand = typeof entry.command === 'string' && entry.command !== ''
    const hasUrl = typeof entry.url === 'string' && entry.url !== ''
    if (hasCommand) {
      parsed.set(name, {
        transport: 'stdio',
        command: entry.command,
        args: Array.isArray(entry.args) ? entry.args.filter(arg => typeof arg === 'string') : [],
        env: plainStringMap(entry.env),
        cwd: typeof entry.cwd === 'string' ? entry.cwd : '',
      })
    } else if (hasUrl) {
      parsed.set(name, {
        transport: 'streamable-http',
        url: entry.url,
        headers: plainStringMap(entry.headers),
      })
    } else {
      parsed.set(name, { invalid: 'neither "command" nor "url"' })
    }
  }
  return parsed
}

/** Keep only string→string entries of a declared map. */
function plainStringMap(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, v]),
  )
}

/** Build a manager registration (McpServerRegistration shape) from a parsed entry. */
function toRegistration(entry, env) {
  if (entry.transport === 'stdio') {
    const childEnv = {}
    for (const key of STD_ENV_KEYS) {
      const value = env[key]
      if (typeof value === 'string' && value !== '' && !SECRET_RE.test(key)) childEnv[key] = value
    }
    for (const [key, value] of Object.entries(entry.env)) childEnv[key] = value
    return {
      transport: 'stdio',
      command: entry.command,
      args: entry.args,
      env: childEnv,
      cwd: entry.cwd,
      toolLoading: 'on-demand',
    }
  }
  return {
    transport: 'streamable-http',
    url: entry.url,
    headers: entry.headers,
    toolLoading: 'on-demand',
  }
}

/** One enabled server: the cwd it came from and its registration disposer. */
class EnabledServer {
  constructor(cwd, dispose) {
    this.cwd = cwd
    this.dispose = dispose
  }
}

/**
 * Register the `mcp` proxy tool for the plugin's lifetime.
 * @param ctx - the plugin context; provides `tools`, `mcpManager`, `workingDirectory`.
 */
export function apply(ctx) {
  /** registration name → enabled server. */
  const enabled = new Map()

  /** Resolve the calling agent's session directory (fall back to process.cwd()). */
  function cwdOf(agent) {
    return agent === undefined
      ? process.cwd()
      : (ctx.workingDirectory?.get(agent.session) ?? process.cwd())
  }

  /**
   * Manager registration name for one server of one cwd. The manager (and the
   * MCP client host) require `/^[A-Za-z0-9_-]{1,32}$/`, so the .mcp.json key is
   * sanitized and the cwd scope tag is joined with `__` instead of `@`; the
   * model-facing `mcp__<name>__<tool>` public names stay distinct per project.
   */
  function registrationName(serverName, cwd) {
    const tag = scopeTag(cwd)
    const clean = serverName.replace(/[^A-Za-z0-9_-]/g, '_')
    const maxName = 32 - tag.length - 2
    const trimmed = clean.length > maxName ? `${clean.slice(0, maxName - 7)}~${clean.slice(-6)}` : clean
    return `${trimmed}__${tag}`
  }

  /** Read `<cwd>/.mcp.json`; returns { entries, mtimeMs } or { error }. */
  async function readConfig(cwd, signal) {
    const file = path.join(cwd, '.mcp.json')
    let info
    try {
      info = await stat(file, { signal })
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      return { error: '.mcp.json not found in the current directory.' }
    }
    if (!info.isFile()) return { error: '.mcp.json exists but is not a regular file.' }
    let text
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      return { error: `Failed to read .mcp.json: ${String(error)}` }
    }
    const parsed = parseMcpJson(text)
    if (parsed instanceof Error) return { error: `Invalid .mcp.json: ${parsed.message}` }
    if (parsed.size === 0) return { error: '.mcp.json declares no servers.' }
    return { entries: parsed }
  }

  /** Render the canonical value as a single text block. */
  function renderValue(_args, value) {
    return [{ type: 'text', text: typeof value?.text === 'string' ? value.text : '(empty result)' }]
  }

  ctx.tools.register(defineTool({
    name: 'mcp',
    host: 'independent',
    description: [
      'Manage Claude Code style .mcp.json MCP servers declared for the current session directory.',
      'Actions: "list" (default) shows declared and enabled servers; "search" probes one server (connect, list its tools, close) without enabling it;',
      '"enable" connects a server for this plugin\'s lifetime with on-demand tool loading (its tools appear as mcp__<name>__<tool> plus a mcp__<name>__load_tools loader, cataloged in the system prompt);',
      '"disable" disconnects it; "reload" re-reads .mcp.json (enabled servers keep running; edited entries apply on disable/enable).',
      'Enable a server before calling its mcp__<name>__* tools.',
    ].join(' '),
    parameters: {
      type: { type: 'string', required: true, enum: ['list', 'search', 'enable', 'disable', 'reload'],
        description: 'What to do with the project MCP servers.' },
      name: { type: 'string', description: 'Server name from .mcp.json; required for search, enable, and disable.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
      render: renderValue,
    },
    presentCall: args => ({ card: 'generic', title: `MCP servers: ${args.type}`, kind: 'other', ...(args.name === undefined ? {} : { rawInput: args.name }) }),
    async execute(args, exec) {
      const action = args.type
      const serverArg = args.name
      const cwd = cwdOf(exec.agent)
      const table = tableFor(exec.agent)

      if (action === 'list' || action === 'reload') {
        const config = await readConfig(cwd, exec.signal)
        if (config.error !== undefined) return { text: config.error }
        const declared = [...config.entries.keys()]
        const live = [...enabled.entries()]
          .filter(([, server]) => server.cwd === cwd)
          .map(([regName]) => regName.split('__')[0])
        if (action === 'reload') {
          return { text: line(table, 'reloaded', { enabled: live.length > 0 ? live.join(', ') : declared.join(', ') }) }
        }
        const available = line(table, 'available_list', { list: declared.join(', ') })
        const current = live.length > 0
          ? ' ' + line(table, 'enabled_list', { list: live.join(', ') })
          : ' ' + line(table, 'none_enabled')
        return { text: available + current }
      }

      if (action === 'search') {
        if (serverArg === undefined) return { text: 'search requires a server name.' }
        const config = await readConfig(cwd, exec.signal)
        if (config.error !== undefined) return { text: config.error }
        const entry = config.entries.get(serverArg)
        if (entry === undefined) {
          return { text: line(table, 'enabled_not_found', { name: serverArg, list: [...config.entries.keys()].join(', ') }) }
        }
        if (entry.invalid !== undefined) {
          return { text: line(table, 'error_transport', { name: serverArg }) + ` (${entry.invalid})` }
        }
        const regName = registrationName(serverArg, cwd)
        const temporary = !enabled.has(regName)
        let disposer
        try {
          disposer = ctx.mcpManager.register(regName, toRegistration(entry, process.env))
          const probe = await ctx.mcpManager.probe(regName, { signal: exec.signal })
          if (probe.ok) {
            const server = probe.serverInfo === undefined ? '' : ` (server: ${probe.serverInfo.name} ${probe.serverInfo.version})`
            return { text: line(table, 'search_result', { name: serverArg, state: `ok, ${probe.durationMs}ms${server}`, tools: probe.toolNames.length > 0 ? probe.toolNames.join(', ') : '(none)' }) }
          }
          return { text: line(table, 'search_failed', { name: serverArg, reason: `${probe.stage}: ${probe.message}` }) }
        } catch (error) {
          return { text: line(table, 'search_failed', { name: serverArg, reason: error instanceof Error ? error.message : String(error) }) }
        } finally {
          if (temporary && disposer !== undefined) disposer()
        }
      }

      if (action === 'enable') {
        if (serverArg === undefined) return { text: 'enable requires a server name.' }
        const config = await readConfig(cwd, exec.signal)
        if (config.error !== undefined) return { text: config.error }
        const entry = config.entries.get(serverArg)
        if (entry === undefined) {
          return { text: line(table, 'enabled_not_found', { name: serverArg, list: [...config.entries.keys()].join(', ') }) }
        }
        if (entry.invalid !== undefined) {
          return { text: line(table, 'error_transport', { name: serverArg }) + ` (${entry.invalid})` }
        }
        const regName = registrationName(serverArg, cwd)
        const existing = enabled.get(regName)
        if (existing !== undefined) {
          try { existing.dispose() } catch { /* stale registration */ }
          enabled.delete(regName)
        }
        try {
          const dispose = ctx.mcpManager.register(regName, toRegistration(entry, process.env))
          enabled.set(regName, new EnabledServer(cwd, dispose))
        } catch (error) {
          return { text: line(table, 'error_manager', { reason: error instanceof Error ? error.message : String(error) }) }
        }
        return { text: line(table, 'enabled_one', { name: serverArg }) }
      }

      if (action === 'disable') {
        if (serverArg === undefined) return { text: 'disable requires a server name.' }
        const regName = registrationName(serverArg, cwd)
        const existing = enabled.get(regName)
        if (existing === undefined) return { text: line(table, 'disabled_not_enabled', { name: serverArg }) }
        try { existing.dispose() } finally { enabled.delete(regName) }
        return { text: line(table, 'disabled_one', { name: serverArg }) }
      }

      return { text: `Unknown action "${action}"; use list, search, enable, disable, or reload.` }
    },
  }))

  // Withdraw every enabled server when the plugin unloads.
  ctx.effect(() => () => {
    for (const server of enabled.values()) {
      try { server.dispose() } catch { /* the manager is going away with us */ }
    }
    enabled.clear()
  }, 'dsh-mcp-adapter.enabled-servers')
}
