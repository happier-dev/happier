import { randomUUID } from 'node:crypto';
import { writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentAcpModelControls, AgentProviderBindingAdapter, AgentSessionProviderBinding } from '@happier-dev/plugin-sdk/agents/runtime';
import { projectAnthropicNativeBasePath, readAnthropicNativeCredentialOptionV1 } from '@happier-dev/plugin-sdk/providers';
import { OH_MY_PI_CONNECTED_ACCOUNT_PURPOSES, ohMyPiPurposeOwnedEnvironmentKeys } from './auth/services/accountPurposes.js';

const PROVIDER_ID = 'happier-provider';
const SECRET_ENV_KEY = 'HAPPIER_OH_MY_PI_PROVIDER_API_KEY';
const EXTENSION_PATH = 'provider.mjs';
export const OH_MY_PI_PROVIDER_OWNED_ENV_KEYS = Object.freeze([
  SECRET_ENV_KEY, 'OMP_PROFILE', 'PI_PROFILE', ...new Set(OH_MY_PI_CONNECTED_ACCOUNT_PURPOSES.flatMap(ohMyPiPurposeOwnedEnvironmentKeys)),
]);

export const OH_MY_PI_PROVIDER_BINDING_ADAPTER = {
  v: 1, adapterVersion: 1,
  prepare: () => ({ v: 1, materialization: 'configFile' }),
  materialize(input) {
    const { protocol, normalizedUrl } = input.binding.endpoint;
    const anthropic = protocol === 'anthropic';
    // OMP sends a custom Anthropic endpoint only a bearer key unless x-api-key is configured.
    const xApiKey = anthropic && input.credential.kind === 'apiKey'
      && readAnthropicNativeCredentialOptionV1(input.credential.transport.destination) === 'apiKey';
    const publicHeaders = Object.entries(input.binding.endpoint.publicHeaders);
    // Native string configuration treats an empty environment value as a missing reference.
    if (publicHeaders.some(([, value]) => value === '')) {
      throw new Error('Oh My Pi cannot preserve an empty public header value');
    }
    const model = input.binding.selection.model;
    // OMP refuses a model without a key; an open endpoint ignores this one.
    const credential = input.credential.kind === 'apiKey' ? input.credential.value : 'no-key';
    const headers = publicHeaders.map(([name, value], index) => ({
      name, value, reference: `HAPPIER_OH_MY_PI_PROVIDER_HEADER_${index}`,
    }));
    const headerEnvironment = Object.fromEntries(headers.map(header => [header.reference, header.value]));
    const config = {
      api: anthropic ? 'anthropic-messages' : protocol === 'openai-chat' ? 'openai-completions' : 'openai-responses',
      // OMP's Anthropic client appends /v1/messages itself.
      baseUrl: anthropic ? projectAnthropicNativeBasePath(normalizedUrl).replace(/\/$/u, '') : normalizedUrl,
      headers: { ...Object.fromEntries(headers.map(header => [header.name, header.reference])), ...(xApiKey ? { 'x-api-key': SECRET_ENV_KEY } : {}) },
      // OMP's native custom-model owner supplies its defaults for omitted facts.
      models: [{ id: model.id, name: model.name, ...(model.capabilities?.reasoningControls === 'supported' ? { reasoning: true } : model.capabilities?.reasoningControls === 'unsupported' ? { reasoning: false } : {}), ...(model.contextWindowTokens === undefined ? {} : { contextWindow: model.contextWindowTokens }) }],
    };
    return {
      v: 1, kind: 'configFile', nativeHome: true,
      env: OH_MY_PI_PROVIDER_OWNED_ENV_KEYS.map(name => ({ name, value: name === SECRET_ENV_KEY ? credential : null, source: 'provider' as const })),
      files: [{ relativePath: EXTENSION_PATH, utf8: providerExtensionSource(headerEnvironment, config) }],
    };
  },
} satisfies AgentProviderBindingAdapter;

/**
 * Oh My Pi reopens a conversation on the model stored in it, before the host can choose another one,
 * and refuses the conversation when that model isn't registered. So the models this conversation used
 * are registered beside the selected one while it is reopened. The host then sets the selected model.
 * Only model names are read. An unreadable record adds nothing and Oh My Pi's own answer stands.
 */
function providerExtensionSource(headerEnvironment: Readonly<Record<string, string>>, config: Readonly<Record<string, unknown>>): string {
  return `import { readFile } from 'node:fs/promises';
const provider = ${JSON.stringify(PROVIDER_ID)};
const config = { ...${JSON.stringify(config)}, apiKey: ${JSON.stringify(SECRET_ENV_KEY)} };
export default function(pi) {
  Object.assign(process.env, ${JSON.stringify(headerEnvironment)});
  pi.registerProvider(provider, config);
  pi.on('session_before_switch', async (event, context) => {
    if (!event.targetSessionFile) return;
    const earlier = new Set();
    const record = await readFile(event.targetSessionFile, 'utf8').catch(() => '');
    for (const line of record.split('\\n')) {
      if (!line.includes('"model_change"')) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (entry?.type === 'model_change' && typeof entry.model === 'string' && entry.model.startsWith(provider + '/')) earlier.add(entry.model.slice(provider.length + 1));
    }
    for (const { id } of config.models) earlier.delete(id);
    if (earlier.size > 0) context.modelRegistry.registerProvider(provider, { ...config,
      models: [...config.models, ...[...earlier].map(id => ({ id, name: id }))] });
  });
}
`;
}

export function ohMyPiProviderLaunch(binding: AgentSessionProviderBinding | undefined): Readonly<{ args: readonly string[]; requiredFiles: readonly string[] }> {
  if (!binding) return { args: [], requiredFiles: [] };
  if (binding.materialization.kind !== 'configFile') throw new Error('Oh My Pi requires its Provider configuration');
  // The native loader defers this qualified model until extensions register.
  const extensionPath = join(binding.materialization.rootPath, EXTENSION_PATH);
  return { args: ['--extension', extensionPath, '--model', nativeProviderModelId(binding.model.id)], requiredFiles: [extensionPath] };
}

function nativeProviderModelId(modelId: string): string {
  return `${PROVIDER_ID}/${modelId}`;
}

export function ohMyPiProviderModelControls(binding: AgentSessionProviderBinding | undefined, nativeModelProvider?: string): AgentAcpModelControls {
  if (!binding && !nativeModelProvider) return { catalogConfidence: 'account_unverified', projectModel: (_raw, model) => model };
  const canonicalId = binding?.model.id;
  const nativeId = canonicalId === undefined ? null : nativeProviderModelId(canonicalId);
  // Account preparation selects the subscription or API-key route once.
  const prefix = !binding && nativeModelProvider ? nativeModelProvider + '/' : null;
  const decode = (id: string) => {
    if (id === nativeId && canonicalId !== undefined) return canonicalId;
    return prefix && id.startsWith(prefix) ? id.slice(prefix.length) : id;
  };
  return {
    catalogConfidence: 'account_unverified',
    projectModel: (_raw, model) => model,
    projectModelId: ({ modelId }) => decode(modelId),
    projectModelState: ({ normalizedModelState }) => ({
      currentModelId: decode(normalizedModelState.currentModelId),
      availableModels: normalizedModelState.availableModels.map(model => ({ ...model, id: decode(model.id) })),
    }),
    resolveModelUpdate: ({ modelId }) => {
      if (binding && modelId !== canonicalId && modelId !== nativeId) {
        throw new Error('Oh My Pi model selection does not match the Session Provider binding');
      }
      return { modelId: nativeId ?? (prefix && !modelId.includes('/') ? prefix + modelId : modelId) };
    },
  };
}

/** OMP models.yml accepts JSON and resolves apiKey environment references ahead of stored login. */
export async function writeOhMyPiNativeAccountOverrides(
  nativeHome: string,
  providers: Readonly<Record<string, Readonly<{ apiKey: string; baseUrl?: string }>>>,
): Promise<void> {
  // This is the host-prepared native home; its lifecycle remains with that owner.
  const target = join(nativeHome, 'models.yml');
  const temporary = join(nativeHome, `models.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify({ providers })}\n`, { mode: 0o600, flag: 'wx' });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}
