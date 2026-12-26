export const PROVIDER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export const PROVIDER_DISCOVERY_FORMATS = ['openai', 'openrouter', 'litellm'];

export const PROVIDER_PACKAGES = [
  '@opencode/ai/providers/openai-compatible',
  '@opencode/ai/providers/openai-compatible/responses',
  '@opencode/ai/providers/openai',
  '@opencode/ai/providers/openai/chat',
  '@opencode/ai/providers/openai/responses',
  '@opencode/ai/providers/anthropic',
  '@opencode/ai/providers/anthropic-compatible',
  '@opencode/ai/providers/google',
  '@opencode/ai/providers/google-vertex',
  '@opencode/ai/providers/azure',
  '@opencode/ai/providers/amazon-bedrock',
  '@opencode/ai/providers/openrouter',
  '@opencode/ai/providers/xai',
];

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function bad(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function optionalString(value, label) {
  if (value === undefined) return;
  if (typeof value !== 'string' || !value.trim()) throw bad(`${label} must be a non-empty string`);
}

function optionalObject(value, label) {
  if (value === undefined) return;
  if (!isObject(value)) throw bad(`${label} must be an object`);
}

function optionalModelLimit(value, label) {
  optionalObject(value, label);
  if (value === undefined) return;
  for (const key of ['context', 'input', 'output']) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== 'number' || !Number.isSafeInteger(value[key]) || value[key] <= 0) {
      throw bad(`${label}.${key} must be a positive whole number of tokens`);
    }
  }
}

function validateProviderId(id) {
  if (typeof id !== 'string' || !PROVIDER_ID_RE.test(id)) {
    throw bad('Provider ID must be letters, digits, dot, dash or underscore (1-64 characters)');
  }
}

export function validateProviderConfig(provider) {
  if (!isObject(provider)) throw bad('Provider config must be an object');
  optionalString(provider.name, 'Provider name');
  optionalString(provider.package, 'Provider package');
  optionalString(provider.canonical, 'Provider canonical');
  optionalString(provider.identity, 'Provider identity');
  optionalObject(provider.settings, 'Provider settings');
  optionalObject(provider.body, 'Provider body');

  if (provider.settings !== undefined) {
    optionalString(provider.settings.baseURL, 'settings.baseURL');
    optionalString(provider.settings.apiKey, 'settings.apiKey');
  }

  if (provider.env !== undefined) {
    if (!Array.isArray(provider.env) || provider.env.some((name) => typeof name !== 'string' || !name.trim())) {
      throw bad('Provider env must be an array of environment variable names');
    }
  }

  if (provider.headers !== undefined) {
    if (!isObject(provider.headers) || Object.values(provider.headers).some((value) => typeof value !== 'string')) {
      throw bad('Provider headers must be an object of string values');
    }
  }

  if (provider.models !== undefined) {
    if (!isObject(provider.models)) throw bad('Provider models must be an object keyed by model ID');
    for (const [modelId, model] of Object.entries(provider.models)) {
      if (!modelId.trim()) throw bad('Provider model IDs cannot be empty');
      if (!isObject(model)) throw bad(`Model "${modelId}" must be an object`);
      optionalString(model.modelID, `Model "${modelId}" modelID`);
      if (model.name !== undefined && typeof model.name !== 'string') throw bad(`Model "${modelId}" name must be a string`);
      if (model.disabled !== undefined && typeof model.disabled !== 'boolean') throw bad(`Model "${modelId}" disabled must be true or false`);
      for (const key of ['settings', 'headers', 'body', 'capabilities', 'compatibility', 'cost']) {
        optionalObject(model[key], `Model "${modelId}" ${key}`);
      }
      optionalModelLimit(model.limit, `Model "${modelId}" limit`);
      if (model.variants !== undefined && !Array.isArray(model.variants)) throw bad(`Model "${modelId}" variants must be an array`);
    }
  }

  if (provider.discovery !== undefined) {
    if (!isObject(provider.discovery)) throw bad('Provider discovery must be an object');
    if (!PROVIDER_DISCOVERY_FORMATS.includes(provider.discovery.format)) {
      throw bad(`Provider discovery format must be one of: ${PROVIDER_DISCOVERY_FORMATS.join(', ')}`);
    }
    if (provider.discovery.path !== undefined) {
      if (typeof provider.discovery.path !== 'string' || !provider.discovery.path.startsWith('/')) {
        throw bad('Provider discovery path must be a URL path starting with /');
      }
    }
  }

  return provider;
}

/** Read custom provider entries from a resolved config object. */
export function readProviders(config = {}) {
  const providers = isObject(config?.providers) ? config.providers : {};
  return {
    providers: Object.entries(providers)
      .filter(([, provider]) => isObject(provider))
      .map(([id, provider]) => {
        const settings = isObject(provider.settings) ? provider.settings : {};
        const models = isObject(provider.models) ? provider.models : {};
        return {
          id,
          name: typeof provider.name === 'string' ? provider.name : '',
          package: typeof provider.package === 'string' ? provider.package : '',
          canonical: typeof provider.canonical === 'string' ? provider.canonical : '',
          baseURL: typeof settings.baseURL === 'string' ? settings.baseURL : '',
          env: Array.isArray(provider.env) ? provider.env.filter((name) => typeof name === 'string') : [],
          discovery: isObject(provider.discovery) ? provider.discovery : null,
          models: Object.entries(models)
            .filter(([, model]) => isObject(model))
            .map(([modelId, model]) => ({
              id: modelId,
              modelID: typeof model.modelID === 'string' ? model.modelID : '',
              name: typeof model.name === 'string' ? model.name : '',
              limit: isObject(model.limit) ? model.limit : null,
              disabled: model.disabled === true,
            })),
          config: provider,
        };
      }),
  };
}

/** Ops for adding or replacing a custom provider in the active config. */
export function providerSetOps(config, id, provider) {
  validateProviderId(id);
  validateProviderConfig(provider);
  return [{ op: 'set', path: ['providers', id], value: provider }];
}

export function providerRemoveOps(config, id) {
  validateProviderId(id);
  return [{ op: 'remove', path: ['providers', id] }];
}
