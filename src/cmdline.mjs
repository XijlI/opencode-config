/**
 * Quote arguments for `cmd.exe /d /s /c "..."` (used only when a Windows shim must run).
 * Metacharacters are caret-escaped; `.cmd`/`.bat` shims that expand `%*` re-parse their
 * arguments, so those need a second round of escaping.
 */
const CMD_META_RE = /([()\][%!^"`<>&|;, *?])/g;

export function escapeCmdCommand(value) {
  return String(value).replace(CMD_META_RE, '^$1');
}

export function escapeCmdArgument(value, doubleEscape = false) {
  let arg = String(value);
  arg = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1');
  arg = `"${arg}"`;
  arg = arg.replace(CMD_META_RE, '^$1');
  if (doubleEscape) arg = arg.replace(CMD_META_RE, '^$1');
  return arg;
}

export function buildCmdLine(file, args = [], { doubleEscape = /\.(cmd|bat)$/i.test(file) } = {}) {
  const parts = [escapeCmdCommand(file), ...args.map((arg) => escapeCmdArgument(arg, doubleEscape))];
  return `"${parts.join(' ')}"`;
}
