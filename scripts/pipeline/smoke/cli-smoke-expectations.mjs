// @ts-check

/**
 * What an installed CLI must bring, written by hand. Don't derive it from the generated registry: the smoke test
 * compares the two. `scripts/release/cli_smoke_expectations.contract.test.mjs` compares it with the plugins' source
 * in seconds, so a new provider is noticed before a whole CLI is built.
 */
export const EXPECTED_PROVIDER_PACKAGES = Object.freeze([
  { packageName: '@happier-dev/plugins-claude', pluginId: 'happier.agent.claude', providerIds: ['anthropic'] },
  { packageName: '@happier-dev/plugins-cliproxyapi', pluginId: 'happier.provider.cliproxyapi', providerIds: ['cliproxyapi'] },
  {
    packageName: '@happier-dev/plugins-cloudflare-ai-gateway',
    pluginId: 'happier.provider.cloudflare-ai-gateway',
    providerIds: [
      'cloudflare-ai-gateway',
      'cloudflare-ai-gateway-account',
      'cloudflare-ai-gateway-auto-router',
      'cloudflare-ai-gateway-openrouter',
    ],
  },
  { packageName: '@happier-dev/plugins-deepseek', pluginId: 'happier.provider.deepseek', providerIds: ['deepseek'] },
  { packageName: '@happier-dev/plugins-kilo', pluginId: 'happier.agent.kilo', providerIds: ['kilo-gateway'] },
  { packageName: '@happier-dev/plugins-lmstudio', pluginId: 'happier.provider.lmstudio', providerIds: ['lmstudio'] },
  { packageName: '@happier-dev/plugins-minimax', pluginId: 'happier.provider.minimax', providerIds: ['minimax', 'minimax-cn'] },
  { packageName: '@happier-dev/plugins-ollama', pluginId: 'happier.provider.ollama', providerIds: ['ollama', 'ollama-cloud'] },
  { packageName: '@happier-dev/plugins-openai-models', pluginId: 'happier.provider.openai', providerIds: ['openai'] },
  { packageName: '@happier-dev/plugins-openrouter', pluginId: 'happier.provider.openrouter', providerIds: ['openrouter'] },
  { packageName: '@happier-dev/plugins-vercel-ai-gateway', pluginId: 'happier.provider.vercel-ai-gateway', providerIds: ['vercel-ai-gateway'] },
  { packageName: '@happier-dev/plugins-zai', pluginId: 'happier.provider.zai', providerIds: ['zai'] },
]);

const SMOKE_ENDPOINT = 'https://example.invalid/v1';

/** One Agent for each way an Agent receives a provider. */
export const EXPECTED_PROVIDER_MATERIALIZERS = Object.freeze([
  // Claude adds /v1 itself, so its address comes without it.
  { agentId: 'claude', packageName: '@happier-dev/plugins-claude', protocol: 'anthropic', materialization: 'spawnEnv', address: 'https://example.invalid' },
  { agentId: 'codex', packageName: '@happier-dev/plugins-codex', protocol: 'openai-responses', materialization: 'engineConfig', address: SMOKE_ENDPOINT },
  { agentId: 'opencode', packageName: '@happier-dev/plugins-opencode', protocol: 'openai-chat', materialization: 'spawnEnv', address: SMOKE_ENDPOINT },
]);

/** @param {unknown} condition @param {string} message */
export function assertSmoke(condition, message) {
  if (!condition) throw new Error(message);
}

/** @param {readonly string[]} actual @param {readonly string[]} expected */
function sameIds(actual, expected) {
  return JSON.stringify([...actual].sort()) === JSON.stringify([...expected].sort());
}

/**
 * @param {any} manifest
 * @param {(typeof EXPECTED_PROVIDER_PACKAGES)[number]} expected
 */
export function assertProviderManifest(manifest, expected) {
  assertSmoke(manifest?.id === expected.pluginId, `${expected.packageName} has unexpected plugin id ${manifest?.id}`);
  const ids = (manifest.contributes?.providers ?? []).map((/** @type {any} */ provider) => String(provider.id));
  assertSmoke(
    sameIds(ids, expected.providerIds),
    `${expected.packageName} brings providers ${JSON.stringify(ids)}, expected ${JSON.stringify(expected.providerIds)}`,
  );
}

/** @param {any} registry */
export function assertRegistryProviders(registry) {
  const actual = registry.providers.map((/** @type {any} */ entry) => `${entry.pluginId}/${entry.definition?.id}`);
  const expected = EXPECTED_PROVIDER_PACKAGES.flatMap(({ pluginId, providerIds }) => providerIds.map((id) => `${pluginId}/${id}`));
  assertSmoke(
    sameIds(actual, expected),
    `CLI provider registry mismatch: missing ${JSON.stringify(expected.filter((id) => !actual.includes(id)))}, `
      + `unexpected ${JSON.stringify(actual.filter((/** @type {string} */ id) => !expected.includes(id)))}`,
  );
}

/**
 * Activates one Agent plugin and hands it a provider.
 *
 * @param {{
 *   createPluginTestkit: (input: any) => Promise<any>;
 *   plugin: any;
 *   expected: (typeof EXPECTED_PROVIDER_MATERIALIZERS)[number];
 * }} params
 */
export async function assertProviderMaterializer({ createPluginTestkit, plugin, expected }) {
  const { agentId, materialization, protocol, address } = expected;
  const activation = await createPluginTestkit({
    manifest: plugin.PLUGIN_MANIFEST,
    module: { activate: plugin.activate },
  });
  try {
    const adapter = activation.registration('agents', agentId)?.providerBinding;
    assertSmoke(adapter?.v === 1, `${agentId} activation did not register its Provider adapter`);
    const agentTargetKey = `backend:${agentId}`;
    const connectionId = 'pc_provider_artifact_smoke';
    const prepared = adapter.prepare({ v: 1, agentTargetKey, connectionId });
    const materialized = await adapter.materialize({
      binding: {
        v: 1,
        agentTargetKey,
        selection: { connectionId, model: { id: 'provider-artifact-smoke-model' } },
        contributionKey: null,
        endpoint: {
          endpointTemplateId: 'provider-artifact-smoke',
          normalizedUrl: SMOKE_ENDPOINT,
          protocol,
          publicHeaders: {},
        },
        runtimeCredentialTransport: null,
        compatibilityFingerprint: 'provider-artifact-smoke',
      },
      prepared,
      credential: { kind: 'none' },
    });
    assertSmoke(
      prepared.materialization === materialization && materialized?.kind === materialization,
      `${agentId} received its provider as ${prepared.materialization}/${materialized?.kind}, expected ${materialization}`,
    );
    assertSmoke(
      JSON.stringify(materialized).includes(address),
      `${agentId} did not receive the provider address ${address}`,
    );
  } finally {
    await activation.dispose();
  }
}
