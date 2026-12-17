# @zanger/dsh-mcp-adapter

Connects Claude Code style `.mcp.json` project MCP servers to the Harness MCP manager.

## Usage

1. Put a `.mcp.json` in the session's current (or workspace) directory:

   ```json
   {
     "mcpServers": {
       "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] },
       "web": { "url": "https://example.com/mcp" }
     }
   }
   ```

2. Use the **mcp** tool:
   - `list` — declared and enabled servers
   - `search <name>` — connect + list tools without enabling
   - `enable <name>` — mount tools on demand (`mcp__<name>__<tool>`, loaded via a `load_tools` catalog)
   - `disable <name>` — unmount
   - `reload` — re-read `.mcp.json`

## Behavior notes

- Enabled servers live for the plugin's lifetime; disabling/removing the plugin unmounts them.
- Registration names are sanitized to the manager's `[A-Za-z0-9_-]{1,32}` contract and suffixed with an 8-hex hash of the config directory, so two projects may use the same server key without colliding.
- stdio children receive their declared `env` plus a minimal standard environment (PATH, HOME, TEMP, ...); secret-like harness variables are never inherited.
- No OAuth sign-in for `.mcp.json` servers in v1.
