# @zanger/dsh-mcp-adapter

[English](#english) | [中文](#中文)

<a id="english"></a>
## English

A [DeepSeek Harness (DSH)](https://deepseek.com) plugin that reads **Claude Code style** (and **CodeBuddy style**) `.mcp.json` files and bridges the MCP servers they declare into the DSH MCP manager — so agents get their project MCP tools without any manual manager configuration.

### Why

Both Claude Code and CodeBuddy support project-scoped MCP servers via a `.mcp.json` file in the project root:

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"]
    }
  }
}
```

DSH agents normally need servers configured through the MCP manager by hand. This plugin makes DSH **read `.mcp.json` directly**: declare servers once, in the format your other AI coding tools already use, and they work in DSH too.

### Installation

**From the DSH plugin market (recommended):** open **Plugins** → **Discover** (requires the *Custom plugin indexes* experimental bundle), add the index source `https://raw.githubusercontent.com/Smart900zhang/dsh-mcp-adapter/main/market/index.json`, then install **MCP Adapter (.mcp.json)**.

**From npm:** install the package `@zanger/dsh-mcp-adapter` through the Plugins page's package-install flow (any version ≥ 0.1.1).

**From Git:** install from `https://github.com/Smart900zhang/dsh-mcp-adapter` pinned to a release tag such as `v0.1.1`.

Requires DSH ≥ 0.2.0.

### Usage

1. Put a `.mcp.json` in the **session's current directory** (your workspace root):

   ```json
   {
     "mcpServers": {
       "filesystem": {
         "command": "npx",
         "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
         "env": { "ALLOWED_ROOTS": "/tmp" }
       },
       "web": {
         "url": "https://example.com/mcp",
         "headers": { "Authorization": "Bearer <token>" }
       }
     }
   }
   ```

   Supported entry shapes (same as Claude Code / CodeBuddy):

   | Shape | Fields | Transport |
   |---|---|---|
   | stdio | `command`, `args?`, `env?`, `cwd?` | local process |
   | http | `url`, `headers?` | streamable-http |

2. Ask the agent, or call the **`mcp`** tool directly:

   | Action | Argument | Effect |
   |---|---|---|
   | `list` | — | Show declared and currently enabled servers (default action) |
   | `search <name>` | server name | Connect, list its tools, then close — **without** enabling |
   | `enable <name>` | server name | Mount the server's tools on demand for the plugin's lifetime |
   | `disable <name>` | server name | Unmount the server |
   | `reload` | — | Re-read `.mcp.json` (enabled servers keep running; edited entries apply on the next disable/enable) |

3. After `enable`, the result names the server's registration namespace, and its tools appear as `mcp__<registration>__<tool>` with a `mcp__<registration>__load_tools` loader, cataloged in the system prompt. Call them like any other tool.

### Web GUI status card

When the DSH Web GUI is used (a `webServer` is composed), the adapter adds a read-only **MCP servers (.mcp.json)** card to its own plugin detail page (**Plugins → MCP Adapter (.mcp.json)**). For every session directory that has been read (by the `mcp` tool or by a live session), the card lists the servers declared in its `.mcp.json` with:

- the server name and transport (`stdio` / `http`, or "invalid entry" when it has neither `command` nor `url`);
- an **Enabled / Disabled** badge reflecting whether this DSH process has the server registered by the adapter;
- for enabled servers, the manager's live connection state (`connected · N tools`, `connecting`, `closed`, `failed`, `waiting for credentials`, `waiting for authorization`, `disabled`).

**Refresh** re-reads the host snapshot from the authenticated route `GET /dsh-mcp-adapter/status` (same-origin; `Cache-Control: no-store`). The snapshot only contains directory names, server names, transports, enabled flags, and connection state — never commands, arguments, environment variables, or headers. Without a web server (CLI/TUI) the route is not registered and the `mcp` tool works as before. A freshly installed version needs one client reload (restart the DSH app if the Plugins page does not pick up the new client bundle) before the card appears.

### Behavior notes

- Enabled servers live for the plugin's lifetime; disabling or removing the plugin unmounts them.
- Registration names are sanitized to the manager's `[A-Za-z0-9_-]{1,32}` contract and suffixed with an 8-hex hash of the config directory, so two projects may use the same server key without colliding; keys that change under sanitization, or that are too long, also carry a short hash of the original key.
- `${VAR}` and `${VAR:-default}` references in `command`, `args`, `env`, `cwd`, `url`, and `headers` are expanded from the harness environment when a server is enabled or probed (a plain reference to an unset variable refuses the registration and names that variable). DSH `${credential:REF}` tokens are left for the MCP client to resolve at runtime.
- stdio children receive their declared `env` over the MCP client's own scrubbed parent environment (so the platform's `PATH`, `HOME`, `TEMP`, ... stay available, while secret-like harness variables stay out). An omitted `cwd` is the session directory holding `.mcp.json`; a relative one resolves against it.
- No OAuth sign-in for `.mcp.json` servers in v1.

### Links

- [npm package](https://www.npmjs.com/package/@zanger/dsh-mcp-adapter)
- [Market index](https://raw.githubusercontent.com/Smart900zhang/dsh-mcp-adapter/main/market/index.json)
- License: MIT

<a id="中文"></a>
## 中文

一个 [DeepSeek Harness (DSH)](https://deepseek.com) 插件：读取 **Claude Code 风格**（同样兼容 **CodeBuddy 风格**）的 `.mcp.json` 文件，把其中声明的 MCP 服务器接入 DSH 的 MCP 管理器——agent 无需手动配置就能用上项目级 MCP 工具。

### 为什么需要它

Claude Code 和 CodeBuddy 都支持在项目根目录放一个 `.mcp.json` 来声明项目级 MCP 服务器。DSH 的 agent 原本需要在 MCP 管理器里手动配置每个服务器；本插件让 DSH **直接读取 `.mcp.json`**：一份声明，你的其他 AI 编码工具和 DSH 通用。

### 安装

**从 DSH 插件市场（推荐）：** 打开 **插件** → **发现** 标签（需先开启实验性的 *自定义插件索引* 组合包），添加索引源 `https://raw.githubusercontent.com/Smart900zhang/dsh-mcp-adapter/main/market/index.json`，然后安装 **MCP 适配器（.mcp.json）**。

**从 npm：** 在插件页的包安装流程中安装 `@zanger/dsh-mcp-adapter`（任意 ≥ 0.1.1 的版本）。

**从 Git：** 从 `https://github.com/Smart900zhang/dsh-mcp-adapter` 安装，固定到 `v0.1.1` 等发布标签。

要求 DSH ≥ 0.2.0。

### 用法

1. 在**会话的当前目录**（工作区根目录）放一个 `.mcp.json`：

   ```json
   {
     "mcpServers": {
       "filesystem": {
         "command": "npx",
         "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
         "env": { "ALLOWED_ROOTS": "/tmp" }
       },
       "web": {
         "url": "https://example.com/mcp",
         "headers": { "Authorization": "Bearer <token>" }
       }
     }
   }
   ```

   支持的条目格式（与 Claude Code / CodeBuddy 相同）：

   | 格式 | 字段 | 传输方式 |
   |---|---|---|
   | stdio | `command`、`args?`、`env?`、`cwd?` | 本地进程 |
   | http | `url`、`headers?` | streamable-http |

2. 直接对 agent 说需求，或调用 **`mcp`** 工具：

   | 动作 | 参数 | 效果 |
   |---|---|---|
   | `list` | — | 列出已声明和已启用的服务器（默认动作） |
   | `search <名称>` | 服务器名 | 连接、列出工具后断开——**不**启用 |
   | `enable <名称>` | 服务器名 | 按需挂载该服务器的工具，插件存续期内有效 |
   | `disable <名称>` | 服务器名 | 卸载该服务器 |
   | `reload` | — | 重新读取 `.mcp.json`（已启用的服务器保持运行；修改过的条目在下次 disable/enable 时生效） |

3. `enable` 之后，结果中给出该服务器的注册命名空间，其工具以 `mcp__<registration>__<工具>` 的形式出现，并附带一个 `mcp__<registration>__load_tools` 加载器（目录编入系统提示）。之后即可像普通工具一样调用。

### Web GUI 状态卡片

在 DSH Web GUI 中（组合里存在 `webServer` 时），适配器会在自己的插件详情页（**插件 → MCP 适配器（.mcp.json）**）添加一个只读的 **MCP 服务器（.mcp.json）** 卡片。对每个被读取过的会话目录（由 `mcp` 工具或当前存活的会话触发），卡片列出其 `.mcp.json` 中声明的服务器：

- 服务器名称与传输方式（`stdio` / `http`；既无 `command` 也无 `url` 时显示"无效条目"）；
- **已启用 / 未启用** 徽标，对应当前 DSH 进程中适配器是否已注册该服务器；
- 已启用的服务器还会显示管理器的实时连接状态（`已连接 · N 个工具`、`连接中`、`已关闭`、`失败`、`等待凭据`、`等待授权`、`已禁用`）。

**刷新** 会通过已认证的同源路由 `GET /dsh-mcp-adapter/status`（`Cache-Control: no-store`）重新读取宿主快照。快照只包含目录名、服务器名、传输方式、启用标志和连接状态，绝不包含命令、参数、环境变量或请求头。没有 web 服务器（CLI/TUI）时不会注册该路由，`mcp` 工具照常工作。新安装的版本需要刷新一次客户端（若插件页未加载新的客户端 bundle，请重启 DSH 应用）后卡片才会出现。

### 行为说明

- 已启用的服务器在插件的生命周期内存活；禁用或移除插件时会一并卸载。
- 注册名会被净化为管理器的 `[A-Za-z0-9_-]{1,32}` 约定，并追加配置目录的 8 位十六进制哈希后缀，因此两个项目可以用同一个服务器键而互不冲突；经过净化会变化、或过长的键还会追加一段原键的短哈希。
- `command`、`args`、`env`、`cwd`、`url`、`headers` 中的 `${VAR}` 与 `${VAR:-default}` 引用会在启用/探测时从 harness 环境展开（无默认值的引用若变量未设置，会拒绝注册并指出变量名）。DSH 的 `${credential:REF}` 令牌保持原样，交由 MCP 客户端在运行时解析。
- stdio 子进程声明的 `env` 叠加在 MCP 客户端自带的脱敏父环境之上（平台 `PATH`、`HOME`、`TEMP`……仍可用，harness 的机密类变量仍不会传入）。省略 `cwd` 时使用 `.mcp.json` 所在会话目录；相对 `cwd` 相对该目录解析。
- v1 暂不支持 `.mcp.json` 服务器的 OAuth 登录。

### 链接

- [npm 包](https://www.npmjs.com/package/@zanger/dsh-mcp-adapter)
- [市场索引](https://raw.githubusercontent.com/Smart900zhang/dsh-mcp-adapter/main/market/index.json)
- 许可证：MIT
