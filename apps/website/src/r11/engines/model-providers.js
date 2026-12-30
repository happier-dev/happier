// The one list of model sources Happier ships, for every page that names, counts or draws them (the Model providers wall,
// counts in copy, the Store overview). Add or rename a source here and every consumer follows; never copy these names
// into page data.
//
// SUBSCRIPTIONS: the subscription families the managed gateway routes to other agents, one per connected-account
//   purpose in apps/cli/assets/bundled-plugin-manifests/cliproxyapi.json (openai-, anthropic-, meta-, gemini-,
//   antigravity-, kimi- and xai-upstream), named as the app names the account.
// PROVIDERS: one entry per bundled Provider plugin (a manifest with `contributes.providers`), named as its provider
//   `name`. `kind` is the manifest's kind: frontier and aggregator are APIs and gateways, local is a local model server.
//   MiniMax ships two providers (Global and China) in one plugin, so it counts twice.
// CUSTOM: any OpenAI- or Anthropic-compatible endpoint, added as a custom provider (drawn with the Plug mark).
// `mark` is a key of engines/marks-r11.js MARKS; `icon` a dot icon.

export const SUBSCRIPTIONS = [
  { id: 'claude-subscription', name: 'Claude', mark: 'claude' },
  { id: 'openai-codex', name: 'ChatGPT', mark: 'codex' },
  { id: 'gemini-account', name: 'Gemini', mark: 'gemini' },
  { id: 'antigravity-account', name: 'Antigravity', mark: 'antigravity' },
  { id: 'kimi-code', name: 'Kimi Code', mark: 'kimi' },
  { id: 'xai', name: 'Grok', mark: 'grok' },
  { id: 'muse-account', name: 'Muse', mark: 'muse' },
];

export const PROVIDERS = [
  {
    id: 'anthropic',
    name: 'Anthropic API',
    mark: 'anthropic',
    kind: 'frontier',
  },
  { id: 'openai', name: 'OpenAI API', mark: 'openai', kind: 'frontier' },
  { id: 'deepseek', name: 'DeepSeek', mark: 'deepseek', kind: 'frontier' },
  {
    id: 'minimax',
    name: 'MiniMax',
    note: 'Global and China',
    mark: 'minimax',
    kind: 'frontier',
    count: 2,
  },
  { id: 'zai', name: 'Z.AI', mark: 'zai', kind: 'frontier' },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    mark: 'openrouter',
    kind: 'aggregator',
  },
  {
    id: 'vercel-ai-gateway',
    name: 'Vercel AI Gateway',
    mark: 'vercel',
    kind: 'aggregator',
  },
  {
    id: 'cloudflare-ai-gateway',
    name: 'Cloudflare AI Gateway',
    mark: 'cloudflare',
    kind: 'aggregator',
  },
  {
    id: 'cliproxyapi',
    name: 'CLIProxyAPI',
    mark: 'cliproxyapi',
    kind: 'aggregator',
  },
  { id: 'kilo-gateway', name: 'Kilo Gateway', note: 'Organization model lists', mark: 'kilo', kind: 'aggregator' },
  { id: 'ollama', name: 'Ollama', mark: 'ollama', kind: 'local' },
  { id: 'lmstudio', name: 'LM Studio', mark: 'lmstudio', kind: 'local' },
];

export const CUSTOM = { id: 'custom', name: 'Any compatible endpoint', mark: 'custom-acp' };

/** Clouds and servers people look for by name that are no Provider plugin of their own: a preset, Claude Code's own settings, or a custom provider
 *  (data/providers.js #under-hood). They don't count as model sources. */
export const ALSO_MODELS = [
  { id: 'azure-openai', name: 'Azure OpenAI', mark: 'azure', does: 'Comes as a preset' },
  { id: 'vertex-ai', name: 'Vertex AI', mark: 'googlecloud', does: 'Gemini preset, or inside Claude Code' },
  { id: 'bedrock', name: 'Amazon Bedrock', does: 'Through Claude Code’s own settings' },
  { id: 'foundry', name: 'Microsoft Foundry', mark: 'azure', does: 'Through Claude Code’s own settings' },
  ...['Fireworks', 'Groq', 'Together', 'Mistral', 'Perplexity'].map((name) => ({ id: name.toLowerCase(), name, does: 'As a custom provider' })),
  { id: 'vllm', name: 'vLLM', icon: 'server', does: 'Models on your own server' },
  { id: 'llama-cpp', name: 'llama.cpp', icon: 'server', does: 'Models on your own computer' },
];

export const SUBSCRIPTION_COUNT = SUBSCRIPTIONS.length;
export const PROVIDER_COUNT = PROVIDERS.reduce((n, p) => n + (p.count || 1), 0);
export const LOCAL_PROVIDERS = PROVIDERS.filter((p) => p.kind === 'local');

const tile = ({ name, note, mark, icon }) => ({
  label: name,
  note,
  mark,
  icon,
});

/** The wall, grouped quietly: subscriptions, APIs and gateways, then local servers and your own endpoint last. */
export const PROVIDER_WALL_GROUPS = [
  { label: 'Your subscriptions', items: SUBSCRIPTIONS.map(tile) },
  {
    label: 'APIs and gateways',
    items: PROVIDERS.filter((p) => p.kind !== 'local').map(tile),
  },
  {
    label: 'Local and custom',
    items: [...LOCAL_PROVIDERS.map(tile), tile(CUSTOM)],
  },
];
