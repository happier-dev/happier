import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

import { expect, vi } from 'vitest';

import {
  createConnectedAccountRequestAuthService,
  type ConnectedAccountRequestAuthResolvedBinding,
  type ConnectedAccountRequestAuthService,
  type ConnectedAccountRequestAuthSubject,
} from '../connectedServices/requestAuth/ConnectedAccountRequestAuthService.js';
import { claudeSubscriptionConnectedAccountRuntime } from '../../../../../packages/plugins/claude/src/connectedAccounts/claudeSubscriptionRuntime.js';
import { openAiCodexConnectedAccountRuntime } from '../../../../../packages/plugins/codex/src/connectedAccounts/openAiCodexRuntime.js';
import { preparePiQualifiedConnectedAccounts } from '../../../../../packages/plugins/pi/src/agent/runtime/qualifiedConnectedAccounts.js';
import { PI_REQUEST_AUTH_CAPABILITY_PATH_ENV, resolvePiRequestAuthExtensionPath } from '../../../../../packages/plugins/pi/src/agent/auth/services/requestAuth/index.js';
import { PI_REQUEST_AUTH_DECLARED_PURPOSES, PI_REQUEST_AUTH_PROVIDER_MATERIALIZATIONS } from '../../../../../packages/plugins/pi/src/agent/auth/services/requestAuth/purposes.js';
import { buildPiRequestAuthExtensionSource } from '../../../../../packages/plugins/pi/src/agent/auth/services/requestAuth/source.js';
import { loadPiPoolMoveVendorModules } from '../../../../../packages/plugins/pi/src/agent/auth/services/requestAuth/poolMoveVendorModules.test-support.js';
import { createPiRequestAuthTestWorkspace } from '../../../../../packages/plugins/pi/src/agent/auth/services/requestAuth/workspace.testkit.js';

type ProviderId = 'anthropic' | 'openai-codex';

function anthropicSse(events: readonly Readonly<Record<string, unknown>>[]): Response {
  const body = events.flatMap((event) => [
    `event: ${String(event.type)}`,
    `data: ${JSON.stringify(event)}`,
    '',
  ]).concat('').join('\n');
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function anthropicSuccess(modelId: string, text = 'ok'): Response {
  return anthropicSse([
    {
      type: 'message_start',
      message: {
        id: 'message-success',
        type: 'message',
        role: 'assistant',
        model: modelId,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: 'message_stop' },
  ]);
}

function codexSuccess(text = 'ok'): Response {
  const item = {
    id: 'message-codex-success',
    type: 'message',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  };
  const events = [
    {
      type: 'response.created',
      response: { id: 'response-codex-success', status: 'in_progress' },
    },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item,
    },
    {
      type: 'response.output_text.delta',
      output_index: 0,
      content_index: 0,
      delta: text,
    },
    {
      type: 'response.output_item.done',
      output_index: 0,
      item,
    },
    {
      type: 'response.completed',
      response: {
        id: 'response-codex-success',
        status: 'completed',
        output: [item],
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          total_tokens: 2,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      },
    },
  ];
  return new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}

export function piPoolVendorToken(providerId: ProviderId, accountId: string): string {
  if (providerId === 'anthropic') return `sk-ant-oat-${accountId}`;
  const encoded = Buffer.from(JSON.stringify({
    'https://api.openai.com/auth': { chatgpt_account_id: accountId },
  }), 'utf8').toString('base64url');
  return `header.${encoded}.signature`;
}

export async function startPiPoolMoveVendor(input: Readonly<{
  providerId: ProviderId;
  service: ConnectedAccountRequestAuthResolvedBinding['account']['service'];
  groupId: string;
  readSelection(): ConnectedAccountRequestAuthResolvedBinding | null;
}>) {
  const { providerId, service, groupId, readSelection } = input;
  const purpose = PI_REQUEST_AUTH_DECLARED_PURPOSES[providerId];
  const binding = { purpose, target: { kind: 'group', service, groupId } } as const;
  const use = { purpose, materialization: PI_REQUEST_AUTH_PROVIDER_MATERIALIZATIONS[providerId] };
  const runtime = providerId === 'anthropic' ? claudeSubscriptionConnectedAccountRuntime : openAiCodexConnectedAccountRuntime;
  const signal = new AbortController().signal;
  const materialize = async (request: Parameters<typeof runtime.materialize>[0], accountId: string) => {
    const token = piPoolVendorToken(providerId, accountId);
    const values: Record<string, string> = providerId === 'anthropic'
      ? { setupToken: token } : { accessToken: token, providerAccountId: accountId };
    return await runtime.materialize(request, {
      account: { service, accountId },
      configuration: { target: { modeId: providerId === 'anthropic' ? 'setup-token' : 'oauth' } },
      credentials: { async get(key: string) { return values[key] ?? null; } },
      signal,
    } as Parameters<typeof runtime.materialize>[1]);
  };
  const subject: ConnectedAccountRequestAuthSubject = {
    subjectId: 'pi-pool-move',
    isCurrent: () => true,
    registerRedaction: () => undefined,
    resolvePurposeUse: () => ({ binding, use }),
    listPurposeUses: () => [{ binding, use }],
  };
  const unexpected = () => { throw new Error('The vendor did not refuse the request'); };
  const owner = createConnectedAccountRequestAuthService({
    resolveCurrentBinding: readSelection,
    materializeHeaders: async ({ resolved }) => {
      const result = await materialize(use.materialization, resolved.account.accountId);
      if (result.kind !== 'httpHeaders') throw new Error('Expected request auth headers');
      return { headers: result.headers, facts: {} };
    },
    refreshAfterAuthFailure: unexpected,
    reportQuotaFailure: unexpected,
  });
  return await startPiPoolVendor({
    initialProvider: providerId,
    providerIds: [providerId],
    lookup: async () => await owner.lookupRequestAuth({ subject, purpose }),
    prepare: async (root, agentDir) => {
      const prepared = await preparePiQualifiedConnectedAccounts({
        launchEnvironment: { values: { PI_CODING_AGENT_DIR: agentDir, [PI_REQUEST_AUTH_CAPABILITY_PATH_ENV]: join(root, 'capability.json') }, unset: [] },
        context: { signal, services: { connectedAccounts: {
          async getBinding(requestedPurpose) {
            if (requestedPurpose !== purpose.purpose) return null;
            const resolved = readSelection();
            return resolved && { ...resolved, purpose: requestedPurpose, service, target: { kind: 'group', displayName: 'Pool' } };
          },
          async materialize(_purpose, request, options) {
            if (!options?.expectedAccount) throw new Error('Missing admitted Connected Account');
            return materialize(request, options.expectedAccount.accountId);
          },
          watch(_purpose, listener) {
            void listener({ kind: 'resync', authorityChanged: false });
            return { dispose() {} };
          },
        } } },
      });
      try {
        expect(prepared.launchEnvironment.values[PI_REQUEST_AUTH_CAPABILITY_PATH_ENV]).toBeDefined();
        await stat(resolvePiRequestAuthExtensionPath(agentDir));
      } finally {
        await prepared.dispose();
      }
    },
  });
}

type VendorProviderId = ProviderId | 'openai';
type LookupRequestAuth = ConnectedAccountRequestAuthService['lookupRequestAuth'];

export async function startPiPoolVendor(input: Readonly<{
  initialProvider: VendorProviderId;
  providerIds: readonly VendorProviderId[];
  lookup?(request: Omit<Parameters<LookupRequestAuth>[0], 'subject'>): ReturnType<LookupRequestAuth>;
  prepare?(root: string, agentDir: string): Promise<void>;
}>) {
  const [pi, providers] = await loadPiPoolMoveVendorModules();
  const root = await createPiRequestAuthTestWorkspace('composed-');
  const agentDir = join(root, 'agent');
  const models = new Map(input.providerIds.map(providerId => {
    const providerModels = providers.builtinProviders().find(candidate => candidate.id === providerId)?.getModels();
    const model = providerId === 'openai' ? providerModels?.find(model => model.id === 'gpt-5.4') : providerModels?.[0];
    if (!model) throw new Error(`Missing native Pi model for ${providerId}`);
    return [providerId, model] as const;
  }));
  const requests: Array<{ prompt: string; authorization: string | null; accountId: string | null }> = [];
  let session: Awaited<ReturnType<typeof pi.createAgentSession>>['session'] | undefined;
  let fetchBoundary: ReturnType<typeof vi.spyOn> | undefined;
  const close = async () => {
    fetchBoundary?.mockRestore();
    session?.dispose();
    await rm(root, { recursive: true, force: true });
  };
  try {
    await mkdir(agentDir);
    await input.prepare?.(root, agentDir);
    const extensionPath = resolvePiRequestAuthExtensionPath(agentDir);
    const bridge = '__happierPiPoolMoveLookup';
    if (input.lookup) {
      await mkdir(join(agentDir, 'extensions'), { recursive: true });
      // Replace the daemon IPC transport at the process boundary, keeping the native Pi extension and owner.
      Object.defineProperty(globalThis, bridge, { configurable: true, value: input.lookup });
      await writeFile(extensionPath, buildPiRequestAuthExtensionSource({
        purposes: Object.fromEntries(input.providerIds.filter((id): id is ProviderId => id !== 'openai').map(providerId => [
          providerId, PI_REQUEST_AUTH_DECLARED_PURPOSES[providerId],
        ])),
        requestAuthClientSource: `
          const lookupConnectedAccountRequestAuth = globalThis.${bridge};
          function reportConnectedAccountAuthFailure() { throw new Error('Unexpected auth refusal'); }
          function reportConnectedAccountQuotaFailure() { throw new Error('Unexpected quota refusal'); }
        `,
      }));
    }
    const settings = pi.SettingsManager.inMemory({ retry: { enabled: false, provider: { maxRetries: 0 } } }, { projectTrusted: true });
    const resourceLoader = new pi.DefaultResourceLoader({
      cwd: root, agentDir, settingsManager: settings, additionalExtensionPaths: input.lookup ? [extensionPath] : [],
      noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    });
    try {
      await resourceLoader.reload();
    } finally {
      Reflect.deleteProperty(globalThis, bridge);
    }
    const originalFetch = globalThis.fetch;
    fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async (arg, init) => {
      const request = new Request(arg, init);
      const providerId = input.providerIds.find(id =>
        new URL(request.url).origin === (id === 'openai' ? 'https://api.openai.com' : PI_REQUEST_AUTH_PROVIDER_MATERIALIZATIONS[id].origin));
      if (!providerId) return originalFetch(arg, init);
      const bytes = Buffer.from(await request.arrayBuffer());
      const decoded = request.headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(bytes) : bytes;
      const body = JSON.parse(decoded.toString('utf8')) as {
        messages?: { role: string; content: string | { text?: string }[] }[];
        input?: { role: string; content: string | { text?: string }[] }[];
      };
      const content = (body.messages ?? body.input)?.filter(item => item.role === 'user').at(-1)?.content;
      const prompt = typeof content === 'string' ? content : content?.map(item => item.text ?? '').join('') ?? '';
      requests.push({ prompt, authorization: request.headers.get('authorization') ?? request.headers.get('x-api-key'), accountId: request.headers.get('chatgpt-account-id') });
      return providerId === 'anthropic' ? anthropicSuccess(models.get('anthropic')!.id) : codexSuccess();
    });
    const modelRuntime = input.lookup ? undefined : await pi.ModelRuntime.create({
      authPath: join(agentDir, 'auth.json'), modelsPath: null, allowModelNetwork: false,
    });
    const result = await pi.createAgentSession({
      ...(modelRuntime ? { modelRuntime } : {}),
      cwd: root, agentDir, model: models.get(input.initialProvider)!, tools: [], thinkingLevel: 'off', resourceLoader,
      sessionManager: pi.SessionManager.inMemory(root), settingsManager: settings,
    });
    const runningSession = result.session;
    session = runningSession;
    expect(result.extensionsResult.errors).toEqual([]);
    return {
      modelId(providerId: VendorProviderId) {
        return `${providerId}/${models.get(providerId)!.id}`;
      },
      readModelId() {
        const model = runningSession.model;
        return model ? `${model.provider}/${model.id}` : null;
      },
      async selectModel(modelId: string) {
        const model = [...models.values()].find(candidate => `${candidate.provider}/${candidate.id}` === modelId);
        if (!model) throw new Error(`Unknown Pi model ${modelId}`);
        await runningSession.setModel(model);
      },
      async send(prompt: string) {
        await runningSession.prompt(prompt);
        const message = runningSession.messages.at(-1);
        expect(message, message?.role === 'assistant' ? message.errorMessage : undefined)
          .toMatchObject({ role: 'assistant', stopReason: 'stop' });
      },
      requests,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
