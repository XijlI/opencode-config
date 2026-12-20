// Tests point HOME/USERPROFILE at temp dirs, but paths.mjs also honours inherited XDG_* vars for
// the "default" profile. When tests are launched from an OpenCode shell running inside an isolated
// profile, XDG_CONFIG_HOME / XDG_DATA_HOME point at that real profile, so clear them before any
// application module reads them. Imported first by every test file.
for (const key of [
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'XDG_RUNTIME_DIR',
]) {
  delete process.env[key];
}
