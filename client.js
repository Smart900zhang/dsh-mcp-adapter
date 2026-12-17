/**
 * @zanger/dsh-mcp-adapter — web client face.
 *
 * Hand-written module bundle: `window.__ModuleLoader__.load` registers a factory
 * (no side effects until the module system imports it). The factory exports a
 * Cordis client plugin that contributes one `plugins.detail.section` card to the
 * adapter's own plugin detail page, showing which `.mcp.json` servers of each
 * session directory are enabled in this DSH process.
 */
window.__ModuleLoader__.load({
  id: '@zanger/dsh-mcp-adapter',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    const PACKAGE_NAME = '@zanger/dsh-mcp-adapter'
    const ROW_ID = 'dsh-mcp-adapter'
    const STATUS_ROUTE = '/dsh-mcp-adapter/status'
    const LOCALE_NS = 'dshMcpAdapterStatus'

    const en = {
      title: 'MCP servers (.mcp.json)',
      hint: 'Servers declared in .mcp.json for each session directory, and whether this DSH process has them enabled.',
      refresh: 'Refresh',
      loading: 'Loading status…',
      error: 'Could not read adapter status: {reason}',
      empty: 'No .mcp.json servers yet. Enable one with the mcp tool, then refresh.',
      noProjects: 'No session directories have been read yet. Run the mcp tool in a session, then refresh.',
      enabledCount: '{count} enabled',
      badgeEnabled: 'Enabled',
      badgeDisabled: 'Disabled',
      stateConnected: 'connected · {count} tools',
      stateConnecting: 'connecting',
      stateClosed: 'closed',
      stateFailed: 'failed',
      stateDisabled: 'disabled',
      stateWaitingCredentials: 'waiting for credentials',
      stateWaitingAuthorization: 'waiting for authorization',
      stateUnknown: 'state unknown',
      transportStdio: 'stdio',
      transportHttp: 'http',
      transportInvalid: 'invalid entry',
      transportUnknown: 'unknown',
      unknownState: '—',
    }
    const zh = {
      title: 'MCP 服务器（.mcp.json）',
      hint: '各会话目录 .mcp.json 中声明的服务器，以及它们在当前 DSH 进程中是否已启用。',
      refresh: '刷新',
      loading: '正在读取状态…',
      error: '无法读取适配器状态：{reason}',
      empty: '还没有 .mcp.json 服务器。先用 mcp 工具启用一个，再刷新。',
      noProjects: '尚未读取任何会话目录。先在某个会话中运行一次 mcp 工具，再刷新。',
      enabledCount: '已启用 {count} 个',
      badgeEnabled: '已启用',
      badgeDisabled: '未启用',
      stateConnected: '已连接 · {count} 个工具',
      stateConnecting: '连接中',
      stateClosed: '已关闭',
      stateFailed: '失败',
      stateDisabled: '已禁用',
      stateWaitingCredentials: '等待凭据',
      stateWaitingAuthorization: '等待授权',
      stateUnknown: '状态未知',
      transportStdio: 'stdio',
      transportHttp: 'http',
      transportInvalid: '无效条目',
      transportUnknown: '未知',
      unknownState: '—',
    }

    const STATE_KEYS = {
      connected: ['stateConnected', true],
      connecting: ['stateConnecting', false],
      closed: ['stateClosed', false],
      failed: ['stateFailed', false],
      disabled: ['stateDisabled', false],
      'waiting-credentials': ['stateWaitingCredentials', false],
      'waiting-authorization': ['stateWaitingAuthorization', false],
    }

    function handleOfSubject(subject) {
      if (subject === null || typeof subject !== 'object') return false
      if (subject.kind === 'bundle') return subject.pkg?.name === PACKAGE_NAME
      if (subject.kind === 'row') return subject.row?.rowId === ROW_ID || subject.pkg?.name === PACKAGE_NAME
      return false
    }

    const S = {
      section: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: 0 },
      head: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
      title: { margin: 0, fontSize: '13px', fontWeight: 600, lineHeight: '20px', color: 'var(--dsw-alias-label-primary)' },
      metric: { fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' },
      button: {
        marginLeft: 'auto', flex: 'none', height: '28px', padding: '0 10px', boxSizing: 'border-box', cursor: 'pointer',
        border: '0.5px solid var(--dsw-alias-border-l3)', borderRadius: 'var(--dsw-radius-sm)', background: 'transparent',
        font: 'inherit', fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-primary)',
      },
      hint: { margin: 0, fontSize: '12px', lineHeight: '1.6', color: 'var(--dsw-alias-label-tertiary)' },
      error: { margin: 0, fontSize: '12px', lineHeight: '1.6', color: 'var(--dsw-alias-state-error-primary)' },
      project: {
        display: 'flex', flexDirection: 'column', gap: '8px', padding: '12px', minWidth: 0,
        border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-lg)',
      },
      cwd: { margin: 0, fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', overflowWrap: 'anywhere' },
      list: { display: 'flex', flexDirection: 'column', gap: '6px', margin: 0, padding: 0, listStyle: 'none' },
      row: {
        display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', padding: '8px 10px', minWidth: 0,
        borderRadius: 'var(--dsw-radius-md)', background: 'var(--dsw-alias-interactive-bg-hover)',
      },
      name: { fontSize: '13px', fontWeight: 500, lineHeight: '20px', color: 'var(--dsw-alias-label-primary)', overflowWrap: 'anywhere' },
      transport: { fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' },
      badge: enabled => ({
        marginLeft: 'auto', flex: 'none', fontSize: '12px', lineHeight: '18px', fontWeight: 500, padding: '1px 8px', borderRadius: '999px',
        color: enabled ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-tertiary)',
        border: '0.5px solid ' + (enabled ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-border-l3)'),
      }),
      state: ok => ({ flex: 'none', fontSize: '12px', lineHeight: '18px', color: ok ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-label-tertiary)' }),
    }

    function stateText(server, t) {
      if (!server.enabled) return ''
      const entry = STATE_KEYS[server.state]
      if (entry === undefined) return server.state === undefined ? t('stateUnknown') : String(server.state)
      const [key, ok] = entry
      return ok ? t(key, { count: String(server.toolCount ?? 0) }) : t(key)
    }

    function transportText(transport, t) {
      if (transport === 'stdio') return t('transportStdio')
      if (transport === 'http') return t('transportHttp')
      if (transport === 'invalid') return t('transportInvalid')
      return t('transportUnknown')
    }

    function StatusSection(props) {
      const { subject, t } = props
      const own = handleOfSubject(subject)
      const [view, setView] = useState({ phase: 'idle' })
      const [tick, setTick] = useState(0)
      const requestId = useRef(0)
      const refresh = useCallback(() => setTick(value => value + 1), [])

      useEffect(() => {
        if (!own) return undefined
        const id = ++requestId.current
        const controller = typeof AbortController === 'function' ? new AbortController() : undefined
        setView(previous => (previous.phase === 'ready' ? previous : { phase: 'loading' }))
        fetch(STATUS_ROUTE, {
          method: 'GET',
          headers: { accept: 'application/json' },
          credentials: 'same-origin',
          cache: 'no-store',
          ...(controller === undefined ? {} : { signal: controller.signal }),
        }).then(async response => {
          let payload
          try { payload = await response.json() } catch { payload = undefined }
          if (id !== requestId.current) return
          if (!response.ok || payload === null || typeof payload !== 'object' || payload.ok !== true) {
            throw new Error(typeof payload?.error === 'string' ? payload.error : `HTTP ${response.status}`)
          }
          setView({ phase: 'ready', data: payload })
        }).catch(error => {
          if (id !== requestId.current) return
          if (error !== null && typeof error === 'object' && error.name === 'AbortError') return
          setView({ phase: 'error', reason: error instanceof Error ? error.message : String(error) })
        })
        return () => {
          requestId.current += 1
          if (controller !== undefined) controller.abort()
        }
      }, [own, tick])

      if (!own) return null

      const projects = view.phase === 'ready' && Array.isArray(view.data.projects) ? view.data.projects : []
      const enabledCount = view.phase === 'ready' && typeof view.data.enabledCount === 'number' ? view.data.enabledCount : 0
      const totalServers = projects.reduce((sum, project) => sum + (Array.isArray(project.servers) ? project.servers.length : 0), 0)

      const children = [
        h('div', { key: 'head', style: S.head },
          h('h3', { key: 'title', style: S.title }, t('title')),
          view.phase === 'ready' ? h('span', { key: 'metric', style: S.metric }, t('enabledCount', { count: String(enabledCount) })) : null,
          h('button', { key: 'refresh', type: 'button', style: S.button, onClick: refresh }, t('refresh')),
        ),
        h('p', { key: 'hint', style: S.hint }, t('hint')),
      ]

      if (view.phase === 'loading' || view.phase === 'idle') {
        children.push(h('p', { key: 'loading', style: S.hint }, t('loading')))
      } else if (view.phase === 'error') {
        children.push(h('p', { key: 'error', role: 'alert', style: S.error }, t('error', { reason: view.reason })))
      } else if (projects.length === 0) {
        children.push(h('p', { key: 'empty', style: S.hint }, t('noProjects')))
      } else {
        if (totalServers === 0) children.push(h('p', { key: 'empty', style: S.hint }, t('empty')))
        projects.forEach((project, index) => {
          const servers = Array.isArray(project.servers) ? project.servers : []
          children.push(h('div', { key: `project-${project.cwd ?? index}`, style: S.project, 'data-mcp-project': project.scope ?? '' },
            h('p', { style: S.cwd }, typeof project.cwd === 'string' ? project.cwd : String(project.cwd ?? '')),
            project.error !== undefined ? h('p', { role: 'alert', style: S.error }, String(project.error)) : null,
            servers.length === 0 ? null : h('ul', { style: S.list }, servers.map(server => {
              const label = stateText(server, t)
              return h('li', { key: server.registration ?? server.name, style: S.row, 'data-mcp-server': server.name ?? '' },
                h('span', { style: S.name }, String(server.name ?? '')),
                h('span', { style: S.transport }, transportText(server.transport, t)),
                label === '' ? null : h('span', { style: S.state(server.state === 'connected') }, label),
                h('span', { style: S.badge(server.enabled === true), 'data-state': server.enabled ? 'enabled' : 'disabled' },
                  server.enabled ? t('badgeEnabled') : t('badgeDisabled')),
              )
            })),
          ))
        })
      }

      return h('section', { className: 'mcp-adapter-status', 'aria-label': t('title'), style: S.section }, ...children)
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(LOCALE_NS, { en, zh }), 'dsh-mcp-adapter: status dictionaries')
      ctx.slots.inject('plugins.detail.section', function* () {
        yield ctx.slots.register({
          name: 'plugins.detail.section',
          id: 'dsh-mcp-adapter.status',
          order: 40,
          locale: LOCALE_NS,
        }, StatusSection)
      })
    }

    exports.name = 'dsh-mcp-adapter-status'
    exports.inject = ['slots', 'locale']
    exports.apply = apply
    return module.exports
  },
})
