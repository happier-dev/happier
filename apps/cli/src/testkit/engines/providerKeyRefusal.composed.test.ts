import { expect, it, vi } from 'vitest';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { createSessionProviderBindingFingerprintV1, type SessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import type { AgentProviderBindingLaunchMaterializationV1 } from '@happier-dev/protocol';
import { readRuntimeIssueMessageMeta } from '../../../../ui/sources/components/sessions/transcript/events/runtimeIssueMessage';
import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { openSession } from './host';
import { withOpenCodeEngine } from './opencode';
import { withPiEngine } from './pi';
import type { SimulatedEngine } from './types';

const connectionId = ProviderConnectionIdSchema.parse('pc_test_gateway');
const baseUrl = 'http://127.0.0.1:43507/v1';

async function openWithSavedSecret(
  engine: SimulatedEngine,
  protocol: 'anthropic' | 'openai-chat' | 'openai-responses',
  materialization: AgentProviderBindingLaunchMaterializationV1 = { v: 1, kind: 'spawnEnv' },
) {
  const agentTargetKey = buildBackendTargetKeyV2({ kind: 'backend', backendId: engine.agentId });
  const binding: SessionProviderBindingMetadataV1 = {
    v: 1, connectionId, contributionKey: null, connectionRevision: 1,
    model: { id: engine.model, name: engine.model },
    protocol, materialization: materialization.kind, compatibilityFingerprint: 'fixture', bindingSecurityFingerprint: 'fixture',
    displaySnapshot: { providerName: 'Test gateway', connectionName: 'Test gateway', connectionRole: 'default', connectionDisplayNameMode: 'automatic' },
    runtimeBindingBasis: {
      v: 1, agentTargetKey, connectionId, contributionKey: null, adapterVersion: 1,
      deployment: { kind: 'external' },
      endpoint: { endpointTemplateId: 'default', normalizedUrl: baseUrl, protocol, publicHeaders: {} },
      runtimeCredentialTransport: {
        id: 'key', protocols: [protocol], uses: ['runtime'],
        destination: protocol === 'anthropic'
          ? { kind: 'httpHeader', name: 'x-api-key', format: 'raw' }
          : { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
      },
      prepared: { v: 1, materialization: materialization.kind },
      credentialAuthorization: {
        connectionSecurityFingerprint: 'connection', grantFingerprint: 'grant',
        selectedSecretBindingId: 'selected', selectedSecretRecordFingerprint: 'secret-record',
      },
      agentSupport: {
        acceptsProtocols: [protocol], required: {},
        credentialSupport: { supportsNoAuth: false, apiKeyTransports: [] },
        authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [] },
        materialization: materialization.kind, applyPolicy: 'restart_session', supportsFreeformModelIds: true,
      },
    },
  };
  return openSession({ ...engine, providerBinding: binding }, 'First message', undefined, undefined, undefined,
    'default', [], undefined, {
      v: 1, materialization,
      sessionBindingMetadata: { ...binding, bindingSecurityFingerprint: createSessionProviderBindingFingerprintV1(binding)! },
    });
}

async function expectKeyRefusal(session: Awaited<ReturnType<typeof openSession>>) {
  expect(await session.outcome()).toMatchObject({ status: 'failed' });
  const issues = session.readAppTranscriptSources().rows.map(row => readRuntimeIssueMessageMeta(row.meta)).filter(Boolean);
  expect(issues).toContainEqual(expect.objectContaining({
    code: 'provider_endpoint_unauthorized', failureCause: expect.objectContaining({ httpStatus: 401 }),
  }));
}

it('names the refused Saved Secret after a Claude retry notice', () => withClaudeEngine(async engine => {
  const session = await openWithSavedSecret(engine, 'anthropic');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([{
      type: 'system', subtype: 'api_retry', error: 'authentication_failed', error_status: 401,
      attempt: 1, max_retries: 10, retry_delay_ms: 527,
    }]);
    await expectKeyRefusal(session);
  } finally { await session.dispose(); }
}));

it('names the refused Saved Secret after an OpenCode API error', () => withOpenCodeEngine(async engine => {
  engine.vendor.refuseKey();
  const session = await openWithSavedSecret({
    ...engine,
    env: { ...engine.env, OPENCODE_CONFIG_CONTENT: JSON.stringify({
      model: `gateway/${engine.model}`,
      provider: { gateway: { npm: '@ai-sdk/openai-compatible', options: { baseURL: baseUrl, apiKey: '{env:TEST_PROVIDER_KEY}' },
        models: { [engine.model]: { name: engine.model } } } },
    }), TEST_PROVIDER_KEY: 'test-key' },
  }, 'openai-chat');
  try {
    await expectKeyRefusal(session);
  } finally { await session.dispose(); }
}));

it('names the refused Saved Secret after a Pi assistant error', () => withPiEngine(async engine => {
  const session = await openWithSavedSecret(engine, 'anthropic', {
    v: 1, kind: 'configFile', rootPath: engine.cwd, relativePaths: ['models.json'],
  });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.failTurn('401 {"type":"error","error":{"type":"authentication_error","message":"Invalid API key"}}');
    await expectKeyRefusal(session);
  } finally { await session.dispose(); }
}));

it('names the refused Saved Secret after a Codex turn failure', () => withCodexEngine(async engine => {
  const modelProvider = 'happier_0123456789abcdef0123456789abcdef';
  const session = await openWithSavedSecret(engine, 'openai-responses', {
    v: 1, kind: 'engineConfig', engineConfig: { v: 1, modelProvider, config: {
      [`model_providers.${modelProvider}`]: {
        name: 'Happier provider', base_url: baseUrl, wire_api: 'responses', env_key: 'HAPPIER_CODEX_PROVIDER_API_KEY',
        requires_openai_auth: false, supports_websockets: false,
      },
    } },
  });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([{ method: 'turn/completed', params: { threadId: '$conversation',
      turn: { id: '$turn', status: 'failed', error: {
        message: 'unexpected status 401 Unauthorized: Incorrect API key provided.',
        codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 401 } }, additionalDetails: null,
      } },
    } }]);
    await expectKeyRefusal(session);
  } finally { await session.dispose(); }
}));
