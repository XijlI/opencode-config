export const PROVIDER_ENV_VAR_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const AUTH_PLACEHOLDER_RE = /^(?:\{env:([A-Za-z_][A-Za-z0-9_]*)\}|\$\{([A-Za-z_][A-Za-z0-9_]*)\})$/;

/** Extract the env variable name from a "{env:NAME}" or "${NAME}" placeholder. */
export function authPlaceholderVar(value) {
  const match = AUTH_PLACEHOLDER_RE.exec(String(value ?? ''));
  return match ? (match[1] || match[2]) : null;
}

/** Find an Authorization header managed by the auth option ("Bearer {env:NAME}" or "Bearer ${NAME}"). */
export function findManagedBearerHeader(headers) {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return null;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== 'authorization' || typeof value !== 'string') continue;
    const match = /^Bearer\s+(.+)$/i.exec(value.trim());
    const variable = match ? authPlaceholderVar(match[1].trim()) : null;
    if (variable) return { key, variable };
  }
  return null;
}

function splitUrlQuery(value) {
  const text = String(value ?? '');
  const hashIndex = text.indexOf('#');
  const hash = hashIndex >= 0 ? text.slice(hashIndex) : '';
  const beforeHash = hashIndex >= 0 ? text.slice(0, hashIndex) : text;
  const queryIndex = beforeHash.indexOf('?');
  const base = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const query = queryIndex >= 0 ? beforeHash.slice(queryIndex + 1) : '';
  return { base, query, hash };
}

function parseQueryParts(query) {
  if (!query) return [];
  return query.split('&').filter(Boolean).map((part) => {
    const eq = part.indexOf('=');
    const rawKey = eq >= 0 ? part.slice(0, eq) : part;
    const rawValue = eq >= 0 ? part.slice(eq + 1) : '';
    let key = rawKey;
    let value = rawValue;
    try { key = decodeURIComponent(rawKey.replace(/\+/g, ' ')); } catch {}
    try { value = decodeURIComponent(rawValue.replace(/\+/g, ' ')); } catch {}
    return { part, key, value };
  });
}

/** Return the env variable used in a placeholder ?key= query parameter, or null. */
export function readManagedQueryKey(baseURL) {
  const { query } = splitUrlQuery(baseURL);
  for (const part of parseQueryParts(query)) {
    if (part.key !== 'key') continue;
    const variable = authPlaceholderVar(part.value);
    if (variable) return variable;
  }
  return null;
}

/** Remove a placeholder ?key= query parameter while keeping other query parameters and fragments. */
export function removeManagedQueryKey(baseURL) {
  const { base, query, hash } = splitUrlQuery(baseURL);
  const parts = parseQueryParts(query)
    .filter((part) => !(part.key === 'key' && authPlaceholderVar(part.value)))
    .map((part) => part.part);
  return `${base}${parts.length ? `?${parts.join('&')}` : ''}${hash}`;
}

/** Set (or replace) the key query parameter as a literal placeholder value such as ${VAR}. */
export function setQueryKeyParam(baseURL, value) {
  const { base, query, hash } = splitUrlQuery(baseURL);
  const parts = parseQueryParts(query)
    .filter((part) => part.key !== 'key')
    .map((part) => part.part);
  parts.push(`key=${value}`);
  return `${base}?${parts.join('&')}${hash}`;
}
