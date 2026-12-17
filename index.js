/**
 * @zanger/dsh-mcp-adapter — Claude Code / CodeBuddy style .mcp.json adapter for the DSH MCP manager.
 *
 * Registers one proxy tool `mcp` that reads `<session cwd>/.mcp.json`, and
 * registers/unregisters its servers with `ctx.mcpManager` on demand, always with
 * `toolLoading: 'on-demand'` so a server's tools mount lazily under its
 * registration namespace with a catalog and a `load_tools` loader.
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

/** Largest `.mcp.json` document the adapter accepts, in bytes. */
export const MAX_CONFIG_BYTES = 1024 * 1024

/** Same-origin HTTP route the web client reads its status snapshot from. */
export const STATUS_ROUTE = '/dsh-mcp-adapter/status'

/** Message readConfig returns when the directory declares no `.mcp.json`. */
const MISSING_CONFIG = '.mcp.json not found in the current directory.'

/** DSH's contract for a manager registration key / model-facing namespace. */
const SERVER_NAME_MAX = 32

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

/** Readable message for an unknown thrown value. */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Short stable suffix for a path, keeping server namespaces distinct across projects. */
export function scopeTag(cwd) {
  return createHash('sha256').update(process.platform === 'win32' ? cwd.toLowerCase() : cwd).digest('hex').slice(0, 8)
}

/**
 * Expand Claude Code style `${VAR}` / `${VAR:-default}` references in one
 * `.mcp.json` string. DSH `${credential:REF}` tokens do not match the variable
 * pattern and stay intact for the MCP client to resolve at runtime.
 * @throws when a plain `${VAR}` reference names an unset environment variable.
 */
export function expandVars(value, env = process.env) {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (whole, name, fallback) => {
    const resolved = env[name]
    if (fallback !== undefined) return resolved === undefined || resolved === '' ? fallback : resolved
    if (resolved === undefined) {
      throw new Error(`environment variable "${name}" referenced by .mcp.json is not set`)
    }
    return resolved
  })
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

/** Keep only string→string own entries of a declared map. */
function plainStringMap(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => typeof v === 'string'),
  )
}

/**
 * Build a manager registration (McpServerRegistration shape) from a parsed entry.
 *
 * Environment: only the entry's declared `env` is forwarded; the MCP client
 * merges it over its own scrubbed parent environment, so the child still gets
 * the platform's `PATH`/`HOME` while secret-bearing harness variables stay out.
 *
 * `cwd`: an omitted `cwd` defaults to the session directory holding `.mcp.json`
 * (spawning with an empty cwd fails); a relative `cwd` resolves against it.
 * @throws when a variable reference cannot be resolved or the URL is unusable.
 */
export function toRegistration(entry, env = process.env, baseCwd = process.cwd()) {
  if (entry.transport === 'stdio') {
    const expandedCwd = expandVars(entry.cwd ?? '', env).trim()
    const cwd = path.resolve(baseCwd, expandedCwd)
    return {
      transport: 'stdio',
      command: expandVars(entry.command, env),
      args: entry.args.map(arg => expandVars(arg, env)),
      env: Object.fromEntries(Object.entries(entry.env).map(([key, value]) => [key, expandVars(value, env)])),
      cwd,
      toolLoading: 'on-demand',
    }
  }
  const expandedUrl = expandVars(entry.url, env).trim()
  let parsed
  try {
    parsed = new URL(expandedUrl)
  } catch {
    throw new Error(`"${entry.url}" is not a valid URL`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`unsupported URL protocol "${parsed.protocol}" — use http: or https:`)
  }
  return {
    transport: 'streamable-http',
    url: parsed.href,
    headers: Object.fromEntries(Object.entries(entry.headers).map(([key, value]) => [key, expandVars(value, env)])),
    toolLoading: 'on-demand',
  }
}

/**
 * Manager registration name for one server of one cwd. The manager and the MCP
 * client host require `/^[A-Za-z0-9_-]{1,32}$/`: the `.mcp.json` key is
 * sanitized and joined with the directory scope tag. Keys that change under
 * sanitization, or that are too long, get a short hash of the original key so
 * two distinct keys never share a registration (and thus a tool namespace).
 */
export function registrationName(serverName, cwd) {
  const tag = scopeTag(cwd)
  const clean = serverName.replace(/[^A-Za-z0-9_-]/g, '_')
  const maxBase = SERVER_NAME_MAX - tag.length - 2
  let base
  if (clean === serverName && clean.length <= maxBase) {
    base = clean
  } else {
    const digest = createHash('sha256').update(serverName).digest('hex').slice(0, 6)
    base = `${clean.slice(0, maxBase - digest.length - 1)}_${digest}`
  }
  return `${base}__${tag}`
}

/** One enabled server: where it came from, its display key, and its disposer. */
class EnabledServer {
  constructor(cwd, serverName, dispose) {
    this.cwd = cwd
    this.scope = scopeTag(cwd)
    this.serverName = serverName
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

  /** Session directories seen by tool calls, so the status view can list them without a live Session. */
  const knownDirs = new Map()
  /** Case-folded dedupe key on Windows, exact path elsewhere. */
  const dirKey = directory => (process.platform === 'win32' ? directory.toLowerCase() : directory)
  function rememberDir(directory) {
    if (typeof directory !== 'string' || directory === '') return
    const key = dirKey(directory)
    if (!knownDirs.has(key)) knownDirs.set(key, directory)
  }

  /** Serialize mutating actions (enable/disable/search) so registrations never race. */
  let queue = Promise.resolve()
  function exclusive(task) {
    const run = queue.then(task, task)
    queue = run.then(() => undefined, () => undefined)
    return run
  }

  /** Resolve the calling agent's session directory (fall back to process.cwd()). */
  function cwdOf(agent) {
    const directory = agent === undefined ? undefined : ctx.workingDirectory?.get(agent.session)
    const cwd = typeof directory === 'string' && directory !== '' ? directory : process.cwd()
    rememberDir(cwd)
    return cwd
  }

  /**
   * Build the read-only snapshot shown by the web client. It never exposes
   * commands, arguments, environment variables, or headers — only names,
   * transports, and enabled/connection state.
   */
  async function statusSnapshot(signal) {
    const dirs = new Map()
    const addDir = directory => {
      if (typeof directory !== 'string' || directory === '') return
      const key = dirKey(directory)
      if (!dirs.has(key)) dirs.set(key, directory)
    }
    for (const directory of knownDirs.values()) addDir(directory)
    for (const server of enabled.values()) addDir(server.cwd)
    try {
      if (typeof ctx.workingDirectory?.defaultDirectory === 'string') addDir(ctx.workingDirectory.defaultDirectory)
    } catch { /* optional directory source */ }
    const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
    if (sessions !== undefined && typeof sessions.list === 'function') {
      try {
        for (const session of sessions.list()) {
          try { addDir(ctx.workingDirectory.get(session)) } catch { /* skip unreadable session */ }
        }
      } catch { /* session listing is best-effort */ }
    }

    let managerViews = []
    if (typeof ctx.mcpManager.list === 'function') {
      try { managerViews = ctx.mcpManager.list() } catch { managerViews = [] }
    }
    const managerByName = new Map()
    for (const view of Array.isArray(managerViews) ? managerViews : []) {
      if (view !== null && typeof view === 'object' && typeof view.name === 'string') managerByName.set(view.name, view)
    }

    const projects = []
    for (const cwd of [...dirs.values()].sort((a, b) => dirKey(a).localeCompare(dirKey(b)))) {
      const config = await readConfig(cwd, signal)
      const scope = scopeTag(cwd)
      const entries = config.entries ?? new Map()
      const listed = [...entries.entries()].map(([name, entry]) => {
        const registration = registrationName(name, cwd)
        const isEnabled = enabled.has(registration)
        const view = isEnabled ? managerByName.get(registration) : undefined
        const state = typeof view?.status?.state === 'string' ? view.status.state : undefined
        return {
          name,
          registration,
          transport: entry.invalid !== undefined ? 'invalid' : entry.transport === 'streamable-http' ? 'http' : 'stdio',
          enabled: isEnabled,
          ...(state === undefined ? {} : { state }),
          ...(typeof view?.status?.toolCount === 'number' ? { toolCount: view.status.toolCount } : {}),
        }
      })
      // Servers enabled from this directory whose key is no longer declared are still shown.
      const known = new Set(listed.map(server => server.name))
      for (const server of enabled.values()) {
        if (server.scope !== scope || known.has(server.serverName)) continue
        const view = managerByName.get(registrationName(server.serverName, cwd))
        const state = typeof view?.status?.state === 'string' ? view.status.state : 'unknown'
        listed.push({
          name: server.serverName,
          registration: registrationName(server.serverName, cwd),
          transport: 'unknown',
          enabled: true,
          state,
          ...(typeof view?.status?.toolCount === 'number' ? { toolCount: view.status.toolCount } : {}),
        })
      }
      if (listed.length > 0 || config.error !== undefined) {
        projects.push({
          cwd,
          scope,
          ...(config.error === undefined ? {} : { error: config.error }),
          servers: listed.sort((a, b) => a.name.localeCompare(b.name)),
        })
      }
    }
    return {
      ok: true,
      updatedAt: Date.now(),
      projects,
      enabledCount: [...enabled.values()].length,
    }
  }

  /**
   * Register the optional web status route when a web server is present.
   * The composition without `webServer` (CLI/TUI) is unaffected; the route's
   * default admission policy requires an authenticated browser Peer.
   */
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (webCtx) => {
      try {
        webCtx.effect(() => webCtx.webServer.register({
          kind: 'exact',
          path: STATUS_ROUTE,
          handler: async (req, res) => {
            if (req.method !== 'GET' && req.method !== 'HEAD') {
              res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
              return
            }
            try {
              const body = JSON.stringify(await statusSnapshot())
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              if (req.method === 'HEAD') res.end()
              else res.end(body)
            } catch (error) {
              res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify({ ok: false, error: messageOf(error) }))
            }
          },
        }), 'dsh-mcp-adapter.status-route')
      } catch (error) {
        // A duplicate route or a non-web server must not break the mcp tool.
        console.warn(`dsh-mcp-adapter: status route unavailable (${messageOf(error)})`)
      }
    })
  }

  /** Read `<cwd>/.mcp.json`; returns { entries } or { error }. */
  async function readConfig(cwd, signal) {
    const file = path.join(cwd, '.mcp.json')
    let info
    try {
      info = await stat(file, { signal })
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      return { error: MISSING_CONFIG }
    }
    if (!info.isFile()) return { error: '.mcp.json exists but is not a regular file.' }
    if (info.size > MAX_CONFIG_BYTES) {
      return { error: `.mcp.json is too large (${info.size} bytes; the limit is ${MAX_CONFIG_BYTES}).` }
    }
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

  /** Probe one (already registered) server and format the localized outcome. */
  async function probeRegistered(serverArg, regName, table, exec) {
    const probe = await ctx.mcpManager.probe(regName, { signal: exec.signal })
    if (probe.ok) {
      const server = probe.serverInfo === undefined ? '' : ` (server: ${probe.serverInfo.name} ${probe.serverInfo.version})`
      const tools = probe.toolNames.length > 0
        ? probe.toolNames.join(', ') + (probe.truncated ? ', …' : '')
        : '(none)'
      return { text: line(table, 'search_result', { name: serverArg, state: `ok, ${probe.durationMs}ms${server}`, tools }) }
    }
    return { text: line(table, 'search_failed', { name: serverArg, reason: `${probe.stage}: ${probe.message}` }) }
  }

  /** Apply a mutating action while holding the exclusive queue. */
  async function mutate(action, serverArg, cwd, table, exec) {
    exec.signal.throwIfAborted()
    if (serverArg === undefined) return { text: `${action} requires a server name.` }

    if (action === 'disable') {
      const regName = registrationName(serverArg, cwd)
      const existing = enabled.get(regName)
      if (existing === undefined) return { text: line(table, 'disabled_not_enabled', { name: serverArg }) }
      enabled.delete(regName)
      try {
        existing.dispose()
      } catch (error) {
        return { text: line(table, 'error_manager', { reason: messageOf(error) }) }
      }
      return { text: line(table, 'disabled_one', { name: serverArg }) }
    }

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

    if (action === 'search') {
      const wasEnabled = enabled.has(regName)
      let registration
      try {
        registration = toRegistration(entry, process.env, cwd)
      } catch (error) {
        return { text: line(table, 'error_registration', { name: serverArg, reason: messageOf(error) }) }
      }
      let temporaryDispose
      try {
        // An enabled server is already registered; probing it again must not re-register it.
        if (!wasEnabled) temporaryDispose = ctx.mcpManager.register(regName, registration)
        return await probeRegistered(serverArg, regName, table, exec)
      } catch (error) {
        return { text: line(table, 'search_failed', { name: serverArg, reason: messageOf(error) }) }
      } finally {
        if (temporaryDispose !== undefined) {
          try { temporaryDispose() } catch { /* already withdrawn */ }
        }
      }
    }

    // enable
    let registration
    try {
      registration = toRegistration(entry, process.env, cwd)
    } catch (error) {
      return { text: line(table, 'error_registration', { name: serverArg, reason: messageOf(error) }) }
    }
    const existing = enabled.get(regName)
    if (existing !== undefined) {
      enabled.delete(regName)
      try { existing.dispose() } catch { /* stale registration */ }
    }
    try {
      const dispose = ctx.mcpManager.register(regName, registration)
      enabled.set(regName, new EnabledServer(cwd, serverArg, dispose))
    } catch (error) {
      return { text: line(table, 'error_manager', { reason: messageOf(error) }) }
    }
    return { text: line(table, 'enabled_one', { name: serverArg, registration: regName }) }
  }

  ctx.tools.register(defineTool({
    name: 'mcp',
    host: 'independent',
    description: [
      'Manage Claude Code style .mcp.json MCP servers declared for the current session directory.',
      'Actions: "list" (default) shows declared and enabled servers; "search" probes one server (connect, list its tools, close) without enabling it;',
      '"enable" connects a server for this plugin\'s lifetime with on-demand tool loading (its tools are published as mcp__<registration>__<tool> plus a mcp__<registration>__load_tools loader, cataloged in the system prompt);',
      '"disable" disconnects it; "reload" re-reads .mcp.json (enabled servers keep running; edited entries apply on disable/enable).',
      'A registration name is the sanitized server key plus a directory hash suffix (returned by enable); enable a server before calling its tools.',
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
        const scope = scopeTag(cwd)
        const live = [...enabled.values()]
          .filter(server => server.scope === scope)
          .map(server => server.serverName)
        if (action === 'reload') {
          return { text: line(table, 'reloaded', { enabled: live.length > 0 ? live.join(', ') : declared.join(', ') }) }
        }
        const available = line(table, 'available_list', { list: declared.join(', ') })
        const current = live.length > 0
          ? ' ' + line(table, 'enabled_list', { list: live.join(', ') })
          : ' ' + line(table, 'none_enabled')
        return { text: available + current }
      }

      if (action === 'search' || action === 'enable' || action === 'disable') {
        return exclusive(() => mutate(action, serverArg, cwd, table, exec))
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
