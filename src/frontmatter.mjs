function unquote(raw) {
  let value = raw.trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  return value;
}

function parseScalar(raw) {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null' || value === '~') return null;
  return unquote(value);
}

/** Minimal frontmatter reader: top-level scalars and one nested mapping level. */
export function parseFrontmatter(content = '') {
  const normalized = content.replace(/^\uFEFF/, '');
  const lines = normalized.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') {
    return { data: {}, body: normalized, hasFrontmatter: false };
  }
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') { end = i; break; }
  }
  if (end === -1) return { data: {}, body: normalized, hasFrontmatter: false };
  const data = {};
  let currentMap = null;
  let mapIndent = null;
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const indent = line.match(/^\s*/)[0].length;
    const match = line.match(/^\s*([^:#][^:]*?)\s*:\s*(.*)$/);
    if (!match) continue;
    const key = match[1].trim();
    const raw = match[2];
    const isBlock = ['>', '>-', '>+', '|', '|-', '|+'].includes(raw.trim());
    if (isBlock) {
      const folded = raw.trim().startsWith('>');
      const collected = [];
      let baseIndent = null;
      let j = i + 1;
      for (; j < end; j++) {
        const next = lines[j];
        if (!next.trim()) { collected.push(''); continue; }
        const nextIndent = next.match(/^\s*/)[0].length;
        if (nextIndent <= indent) break;
        if (baseIndent === null) baseIndent = nextIndent;
        collected.push(next.slice(Math.min(baseIndent, nextIndent)));
      }
      let value;
      if (folded) {
        const paragraphs = [];
        let current = [];
        for (const l of collected) {
          if (l === '') { paragraphs.push(current.join(' ')); current = []; }
          else current.push(l.trim());
        }
        paragraphs.push(current.join(' '));
        value = paragraphs.filter((p, idx) => p || idx < paragraphs.length - 1).join('\n').trim();
      } else {
        value = collected.join('\n').replace(/\n+$/, '');
      }
      if (indent === 0) { data[key] = value; currentMap = null; mapIndent = null; }
      else if (currentMap && (mapIndent === null || indent === mapIndent)) { currentMap[key] = value; }
      i = j - 1;
      continue;
    }
    if (indent === 0) {
      if (raw.trim() === '') {
        currentMap = {};
        mapIndent = null;
        data[key] = currentMap;
      } else {
        currentMap = null;
        mapIndent = null;
        data[key] = parseScalar(raw);
      }
    } else if (currentMap && (mapIndent === null || indent === mapIndent)) {
      mapIndent = indent;
      currentMap[key] = parseScalar(raw);
    }
  }
  const body = lines.slice(end + 1).join('\n').replace(/^\s*\n/, '');
  return { data, body, hasFrontmatter: true };
}

export function descriptionFromMarkdown(body) {
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) return trimmed.replace(/^#+\s*/, '');
    return trimmed;
  }
  return '';
}

/** Set a boolean frontmatter field, preserving the rest of the file. */
export function setFrontmatterField(content, key, value) {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);
  const line = `${key}: ${value ? 'true' : 'false'}`;
  if (lines[0]?.trim() === '---') {
    let end = -1;
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---') { end = i; break; }
    }
    if (end !== -1) {
      const existing = lines.slice(1, end).findIndex((entry) => entry.trim().startsWith(`${key}:`));
      if (existing !== -1) lines[existing + 1] = line;
      else lines.splice(end, 0, line);
      return lines.join(eol);
    }
  }
  return `---${eol}${line}${eol}---${eol}${eol}${content.replace(/^\r?\n/, '')}`;
}

/**
 * Show or hide a skill from the model's available list by editing frontmatter.
 * Writes `disable-model-invocation: true|false` and, when present, updates
 * `metadata.opencode/autoinvoke` (which takes precedence over it) so the
 * requested state actually takes effect. Preserves the rest of the file.
 */
export function setFrontmatterHidden(content, hidden) {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const hide = Boolean(hidden);
  const lines = content.split(/\r?\n/);
  let end = -1;
  if (lines[0]?.trim() === '---') {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---') { end = i; break; }
    }
  }
  const keyLine = `disable-model-invocation: ${hide ? 'true' : 'false'}`;
  if (end === -1) {
    return `---${eol}${keyLine}${eol}---${eol}${eol}${content.replace(/^\r?\n/, '')}`;
  }

  let updated = false;
  for (let i = 1; i < end; i++) {
    if (/^disable-model-invocation\s*:/.test(lines[i])) {
      lines[i] = keyLine;
      updated = true;
    }
  }
  if (!updated) {
    lines.splice(end, 0, keyLine);
    end += 1;
  }

  for (let i = 1; i < end; i++) {
    if (!/^metadata\s*:\s*(?:#.*)?$/.test(lines[i])) continue;
    let mapIndent = null;
    for (let j = i + 1; j < end; j++) {
      const line = lines[j];
      if (!line.trim() || line.trim().startsWith('#')) continue;
      const indentMatch = line.match(/^(\s*)/);
      const indent = indentMatch[1].length;
      if (indent === 0) break;
      if (mapIndent === null) mapIndent = indent;
      if (indent === mapIndent && /^\s*(?:"opencode\/autoinvoke"|'opencode\/autoinvoke'|opencode\/autoinvoke)\s*:/.test(line)) {
        lines[j] = `${indentMatch[1]}opencode/autoinvoke: ${hide ? 'false' : 'true'}`;
      }
    }
    break;
  }
  return lines.join(eol);
}

export function replaceFrontmatterDescription(content, description, name) {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') {
    const header = ['---', `name: ${name}`, `description: ${description}`, '---', ''];
    return header.join(eol) + content;
  }
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') { end = i; break; }
  }
  if (end === -1) return content;
  const replaceOrInsert = (key, value) => {
    const idx = lines.slice(1, end).findIndex((entry) => entry.trim().startsWith(`${key}:`));
    if (idx !== -1) lines[idx + 1] = `${key}: ${value}`;
    else { lines.splice(end, 0, `${key}: ${value}`); end += 1; }
  };
  replaceOrInsert('name', name);
  replaceOrInsert('description', description);
  return lines.join(eol);
}
