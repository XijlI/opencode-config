import { parse, modify, applyEdits, printParseErrorCode } from 'jsonc-parser';

export class JsoncError extends Error {
  constructor(message, errors = []) {
    super(message);
    this.name = 'JsoncError';
    this.errors = errors;
  }
}

/** Parse JSON or JSONC, returning { value, errors }. */
export function parseJsonc(text, fallback = undefined) {
  const errors = [];
  const value = parse(text ?? '', errors, {
    allowTrailingComma: true,
    disallowComments: false,
  });
  if (errors.length) {
    const first = errors[0];
    const detail = `${printParseErrorCode(first.error)} at offset ${first.offset}`;
    return { value: fallback, errors, error: detail };
  }
  return { value, errors: [], error: null };
}

/** Parse and throw on malformed input. */
export function parseJsoncStrict(text) {
  const result = parseJsonc(text);
  if (result.error) throw new JsoncError(`Invalid JSONC: ${result.error}`, result.errors);
  return result.value;
}

function formattingOptions(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return { insertSpaces: true, tabSize: 2, eol };
}

/**
 * Apply a list of edit operations while preserving comments and unrelated formatting.
 * ops: [{ op: 'set' | 'remove', path: string[], value?: unknown }]
 */
export function applyJsoncOps(text, ops) {
  let current = text ?? '';
  for (const op of ops) {
    if (!op || !Array.isArray(op.path)) throw new Error('Edit operation needs a path array');
    const value = op.op === 'remove' ? undefined : op.value;
    const edits = modify(current, op.path, value, {
      formattingOptions: formattingOptions(current),
    });
    current = applyEdits(current, edits);
  }
  return current;
}

/** Replace a whole document with pretty JSON (used only when creating new files). */
export function stringifyJsonc(value) {
  return JSON.stringify(value, null, 2) + '\n';
}
