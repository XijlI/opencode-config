export const MCP_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isNativeMcp(config = {}) {
  const mcp = config?.mcp;
  if (!isObject(mcp)) return false;
  return (isObject(mcp.servers) && !('type' in mcp.servers))
    || (isObject(mcp.timeout) && !('type' in mcp.timeout));
}

/** Read MCP servers from a resolved config object. */
export function readMcpServers(config = {}) {
  const native = isNativeMcp(config);
  const mcp = isObject(config.mcp) ? config.mcp : {};
  const map = native
    ? (isObject(mcp.servers) ? mcp.servers : {})
    : Object.fromEntries(Object.entries(mcp).filter(([key]) => key !== 'timeout' && isObject(mcp[key])));
  return {
    native,
    timeout: native && isObject(mcp.timeout) ? mcp.timeout : undefined,
    servers: Object.entries(map).map(([name, server]) => {
      const disabled = Object.hasOwn(server || {}, 'disabled') ? Boolean(server.disabled) : server?.enabled === false;
      return { name, config: server, enabled: !disabled, disabled, native };
    }),
  };
}

export function validateMcpServer(server) {
  if (!isObject(server)) throw Object.assign(new Error('MCP server must be an object'), { statusCode: 400 });
  const type = server.type;
  if (type && !['local', 'remote', 'sse', 'streamable-http'].includes(type)) {
    throw Object.assign(new Error('Unsupported MCP server type'), { statusCode: 400 });
  }
  if (type === 'local' || (Array.isArray(server.command) && server.command.length)) {
    if (!Array.isArray(server.command) || !server.command.length || server.command.some((part) => typeof part !== 'string')) {
      throw Object.assign(new Error('Local MCP servers need command: ["executable", ...args]'), { statusCode: 400 });
    }
  } else if (!server.url || typeof server.url !== 'string') {
    throw Object.assign(new Error('Remote MCP servers need a url'), { statusCode: 400 });
  }
  return server;
}

/** Ops for adding or replacing a server in the active config. */
export function mcpSetOps(config, name, server) {
  if (!MCP_NAME_RE.test(name)) throw Object.assign(new Error('Invalid MCP server name'), { statusCode: 400 });
  validateMcpServer(server);
  if (isNativeMcp(config)) return [{ op: 'set', path: ['mcp', 'servers', name], value: server }];
  const mcp = isObject(config.mcp) ? config.mcp : null;
  if (mcp && !isNativeMcp(config) && Object.keys(mcp).length > 0) {
    return [{ op: 'set', path: ['mcp', name], value: { ...server, enabled: server.disabled ? false : true, disabled: undefined } }];
  }
  return [{ op: 'set', path: ['mcp', 'servers', name], value: server }];
}

export function mcpRemoveOps(config, name) {
  if (!MCP_NAME_RE.test(name)) throw Object.assign(new Error('Invalid MCP server name'), { statusCode: 400 });
  if (isNativeMcp(config)) return [{ op: 'remove', path: ['mcp', 'servers', name] }];
  return [{ op: 'remove', path: ['mcp', name] }];
}

export function mcpToggleOps(config, name, enabled) {
  if (!MCP_NAME_RE.test(name)) throw Object.assign(new Error('Invalid MCP server name'), { statusCode: 400 });
  const native = isNativeMcp(config) || !isObject(config.mcp) || Object.keys(config.mcp).length === 0;
  if (native) {
    return enabled
      ? [{ op: 'remove', path: ['mcp', 'servers', name, 'disabled'] }]
      : [{ op: 'set', path: ['mcp', 'servers', name, 'disabled'], value: true }];
  }
  return [{ op: 'set', path: ['mcp', name, 'enabled'], value: enabled }];
}
