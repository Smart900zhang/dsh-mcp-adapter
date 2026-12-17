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

3. After `enable`, the server's tools appear as `mcp__<name>__<tool>` with a `mcp__<name>__load_tools` loader, cataloged in the system prompt. Call them like any other tool.

### Behavior notes

- Enabled servers live for the plugin's lifetime; disabling or removing the plugin unmounts them.
- Registration names are sanitized to the manager's `[A-Za-z0-9_-]{1,32}` contract and suffixed with an 8-hex hash of the config directory, so two projects may use the same server key without colliding.
- stdio children receive their declared `env` plus a minimal standard environment (`PATH`, `HOME`, `TEMP`, ...); secret-like harness variables are never inherited.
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

3. `enable` 之后，服务器的工具以 `mcp__<名称>__<工具>` 的形式出现，并附带一个 `mcp__<名称>__load_tools` 加载器（目录编入系统提示）。之后即可像普通工具一样调用。

### 行为说明

- 已启用的服务器在插件的生命周期内存活；禁用或移除插件时会一并卸载。
- 注册名会被净化为管理器的 `[A-Za-z0-9_-]{1,32}` 约定，并追加配置目录的 8 位十六进制哈希后缀，因此两个项目可以用同一个服务器键而互不冲突。
- stdio 子进程只继承声明的 `env` 加最小标准环境（`PATH`、`HOME`、`TEMP`……）；harness 的机密类变量永远不会被继承。
- v1 暂不支持 `.mcp.json` 服务器的 OAuth 登录。

### 链接

- [npm 包](https://www.npmjs.com/package/@zanger/dsh-mcp-adapter)
- [市场索引](https://raw.githubusercontent.com/Smart900zhang/dsh-mcp-adapter/main/market/index.json)
- 许可证：MIT
