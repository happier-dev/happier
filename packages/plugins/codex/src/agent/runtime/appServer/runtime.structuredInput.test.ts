import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentRuntimeJsonValueSchema, type AgentSessionInputFilesService } from '@happier-dev/plugin-sdk/agents/runtime';
import { buildAttachmentMessageMeta, buildUploadedAttachment } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';
import { readAdmittedHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { MODEL_IMAGE_INPUT_UNSUPPORTED_CODE } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';
import { createAgentInputFilesService } from '@/session/attachments/createAgentInputFilesService';
import { resolveTrustedSessionAttachmentLocalImagePaths } from '@/session/attachments/resolveTrustedSessionAttachmentLocalImagePaths';
import { admitSessionStructuredInputV1 } from '@/session/services/admitSessionStructuredInputV1';
import { createCodexNativeEventFixture } from './client.test-support.js';
import { createCodexAppServerRpcError } from './compatibility.js';
import { createCodexNativeAppServerSessionRuntime } from './native.js';
import { createCodexAppServerRuntime, startCodexAppServerRuntime } from './runtime.js';

const UPLOAD_PATH = '.happier/uploads/messages/m1/screenshot.png';
const NATIVE_SKILL_PATH = '/skills/review/SKILL.md';
const NATIVE_SKILL_BODY = '---\nname: review\n---\nCheck the sample against its requirements.';
const VERIFIED_INPUT_FILES: AgentSessionInputFilesService = {
  readVerifiedImage: async () => ({ url: 'data:image/png;base64,verified-pixels', mimeType: 'image/png' }),
};

const clientState = (() => {
  const requests: Array<{ method: string; params: unknown }> = [];
  const notificationHandlers = new Map<string, (params: unknown) => void | Promise<void>>();
  let turnStartCount = 0;
  let rejectStructuredTurnInput = false;
  const readInputLength = (params: unknown): number => {
    const record = params as Readonly<Record<string, unknown>> | null;
    return Array.isArray(record?.input) ? record.input.length : 0;
  };
  return {
    requests,
    reset() {
      requests.length = 0;
      notificationHandlers.clear();
      turnStartCount = 0;
      rejectStructuredTurnInput = false;
    },
    /** Native JSON-RPC rejection boundary for structured turn input. */
    rejectStructuredTurnInput() {
      rejectStructuredTurnInput = true;
    },
    async request(method: string, params?: unknown): Promise<unknown> {
      requests.push({ method, params });
      if (
        rejectStructuredTurnInput
        && (method === 'turn/start' || method === 'turn/steer')
        && readInputLength(params) > 1
      ) {
        throw createCodexAppServerRpcError({ method, code: -32602, message: 'Invalid params: unknown variant in `input`' });
      }
      if (method === 'thread/start' || method === 'thread/resume') {
        return { threadId: 'thread-1' };
      }
      if (method === 'turn/start') {
        turnStartCount += 1;
        return { turnId: `provider-turn-${turnStartCount}` };
      }
      if (method === 'skills/list') {
        return { data: [{ cwd: '/workspace', skills: [{ name: 'review', path: NATIVE_SKILL_PATH, enabled: true }] }] };
      }
      if (method === 'fs/readFile') {
        if ((params as { path: string }).path !== NATIVE_SKILL_PATH) throw new Error('Unexpected native file read');
        return { dataBase64: Buffer.from(NATIVE_SKILL_BODY).toString('base64') };
      }
      if (method === 'turn/steer') {
        const record = params as Readonly<Record<string, unknown>>;
        if (typeof record.clientUserMessageId === 'string') {
          await notificationHandlers.get('item/started')?.({
            threadId: record.threadId,
            turnId: record.expectedTurnId,
            item: {
              id: `provider-user-message-${record.clientUserMessageId}`,
              type: 'userMessage',
              clientId: record.clientUserMessageId,
            },
          });
        }
        return {};
      }
      // Every other app-server call in this fixture is session bookkeeping that this contract does
      // not assert on; answering permissively keeps the fixture to the dispatch path under test.
      return {};
    },
    async notify(): Promise<void> {
      return undefined;
    },
    registerRequestHandler(): () => void {
      return () => undefined;
    },
    registerNotificationHandler(
      method: string,
      handler: (params: unknown) => void | Promise<void>,
    ): () => void {
      notificationHandlers.set(method, handler);
      return () => notificationHandlers.delete(method);
    },
    onExit(): () => void {
      return () => undefined;
    },
    readTurnInput(method: 'turn/start' | 'turn/steer'): readonly unknown[] {
      const request = requests.find((entry) => entry.method === method);
      if (!request) throw new Error(`Codex app-server never issued ${method}`);
      const record = request.params as Readonly<Record<string, unknown>> | null;
      return Array.isArray(record?.input) ? record.input : [];
    },
    readTurnInputs(method: 'turn/start' | 'turn/steer'): readonly (readonly unknown[])[] {
      return requests
        .filter((entry) => entry.method === method)
        .map((entry) => {
          const record = entry.params as Readonly<Record<string, unknown>> | null;
          return Array.isArray(record?.input) ? record.input : [];
        });
    },
  };
})();

function createRuntime(inputFiles?: AgentSessionInputFilesService, mcpCapture?: {
  mcpServers: Record<string, unknown>;
  debug: (message: string, fields?: Readonly<Record<string, unknown>>) => void;
  nativeVersion: string;
}, directory = '/workspace', initialProviderModel?: Parameters<typeof createCodexAppServerRuntime>[0]['initialProviderModel']) {
  return createCodexAppServerRuntime({
    host: {
      ...(inputFiles ? { inputFiles } : {}),
      baseProcessEnv: {},
      logger: {
        debug: mcpCapture?.debug ?? vi.fn(),
        warn: vi.fn(),
      },
      accountUsage: {
        resolveSourceContext: async () => null,
        recordSnapshot: async () => ({ status: 'recorded' }),
        adoptProvisionalRecord: async () => ({
          status: 'adopted',
          fromRecordId: 'paug_v1_from',
          toRecordId: 'paug_v1_to',
        }),
      },
      async createClient() {
        const nativeReceipts = createCodexNativeEventFixture();
        return {
          onNativeEvent: nativeReceipts.onNativeEvent,
          launchFeatures: {
            realtimeConversationAdvertised: false,
            nativeVersion: mcpCapture?.nativeVersion,
          },
          request: clientState.request,
          notify: clientState.notify,
          registerRequestHandler: clientState.registerRequestHandler,
          registerNotificationHandler(method: string, handler: (params: unknown) => void | Promise<void>) {
            return clientState.registerNotificationHandler(method, (params) => {
              nativeReceipts.publish(method, params);
              return handler(params);
            });
          },
          onExit: clientState.onExit,
          dispose: async () => undefined,
        };
      },
    },
    directory,
    happierSessionId: 'session-1',
    initialModelId: initialProviderModel?.id,
    initialProviderModel,
    mcpServers: mcpCapture?.mcpServers,
  });
}

const STRUCTURED_INPUT = {
  v: 1,
  vendorPluginMentions: [
    { vendorPluginRef: 'plugin://gmail@openai-curated', label: 'Gmail' },
  ],
  skillMentions: [
    { id: 'review', name: 'review', path: '/skills/review/SKILL.md', displayName: 'Review' },
  ],
  imageInputs: [
    {
      id: `localImage:${UPLOAD_PATH}`,
      kind: 'localImage',
      mimeType: 'image/png',
      path: UPLOAD_PATH,
      sha256: 'a'.repeat(64),
      sizeBytes: 68,
      provenance: { kind: 'sessionAttachmentUpload' },
    },
  ],
} as const;

describe('Codex app-server structured input dispatch', () => {
  beforeEach(() => {
    clientState.reset();
  });

  it.each(['0.162.1', '0.175.0'])('captures scoped MCP discovery counts on Codex %s', async (nativeVersion) => {
    const debug = vi.fn();
    const request = clientState.request;
    let finishDiscovery!: (response: unknown) => void;
    const discovery = new Promise(resolve => { finishDiscovery = resolve; });
    const rpc = vi.spyOn(clientState, 'request').mockImplementation(async (method, params) => {
      if (method === 'mcpServerStatus/list') {
        expect(params).toEqual({ threadId: 'thread-1', serverName: 'happier__member_tools', detail: 'toolsAndAuthOnly' });
        return discovery;
      }
      return request(method, params);
    });
    const runtime = createRuntime(undefined, {
      debug, nativeVersion,
      mcpServers: { member_tools: { command: 'echo', args: ['private-launch-argument'] } },
    });
    try {
      await expect(startCodexAppServerRuntime(runtime)).resolves.toBe('thread-1');
      finishDiscovery({ data: [{ name: 'happier__member_tools', runtimeStatus: 'connected', tools: { private_tool_name: {} } }] });
      await vi.waitFor(() => expect(debug).toHaveBeenCalledWith('Codex startup phase', {
        phase: 'mcp_discovery', sessionId: 'session-1',
        servers: [{ wireName: 'member_tools', injectedKey: 'happier__member_tools', stage: 'discovered', toolCount: 1 }],
      }));
      expect(JSON.stringify(debug.mock.calls)).not.toMatch(/private-launch-argument|private_tool_name/u);
    } finally {
      finishDiscovery({ data: [] });
      await runtime.dispose();
      rpc.mockRestore();
    }
  });

  it('keeps MCP diagnostics from querying ambient inventory on an older Codex runtime', async () => {
    const debug = vi.fn();
    const runtime = createRuntime(undefined, {
      debug, nativeVersion: '0.120.0', mcpServers: { member_tools: { command: 'echo' } },
    });
    try {
      await expect(startCodexAppServerRuntime(runtime)).resolves.toBe('thread-1');
      expect(clientState.requests.map(({ method }) => method)).not.toContain('mcpServerStatus/list');
      await vi.waitFor(() => expect(debug).toHaveBeenCalledWith('Codex startup phase', {
        phase: 'mcp_discovery', sessionId: 'session-1',
        servers: [{ wireName: 'member_tools', injectedKey: 'happier__member_tools', refusalCode: 'codex_mcp_scoped_status_unavailable' }],
      }));
    } finally {
      await runtime.dispose();
    }
  });

  it('delivers browser images through the verified host service without a text-only fallback', async () => {
    const browserInput = { v: 1, imageInputs: [{ id: 'browser-image', kind: 'localImage',
      path: '.happier/uploads/artifacts/session-1/capture/screen.png', mimeType: 'image/png',
      sha256: 'a'.repeat(64), sizeBytes: 68,
      provenance: { kind: 'browserSessionMedia', sessionId: 'session-1', storage: 'daemon' },
    }] };
    // Public host service boundary; byte verification itself is exercised at the host owner.
    let imageAvailable = false;
    const runtime = createCodexNativeAppServerSessionRuntime(createRuntime({
      readVerifiedImage: async () => imageAvailable
        ? { url: 'data:image/png;base64,verified-pixels', mimeType: 'image/png' }
        : null,
    }), 'session-1');
    const refused = await runtime.send({ inputIds: ['missing-browser-image'], input: { text: 'Inspect', structuredInput: browserInput },
      delivery: { kind: 'newTurn', turnId: 'turn-missing-browser-image' } });
    expect(clientState.readTurnInputs('turn/start')).toHaveLength(0);
    imageAvailable = true;
    await expect(runtime.send({ inputIds: ['browser-1'], input: { text: 'Inspect', structuredInput: browserInput },
      delivery: { kind: 'newTurn', turnId: 'turn-browser' } })).resolves.toEqual({ status: 'admitted' });
    expect(clientState.readTurnInput('turn/start')).toEqual([
      { type: 'text', text: 'Inspect' }, { type: 'image', url: 'data:image/png;base64,verified-pixels' },
    ]);
    expect(refused).toMatchObject({
      status: 'rejected', retryable: false, diagnostic: { code: 'browser_media_unavailable' },
    });
  });

  it.each(['unknown', 'unsupported'] as const)('uses the selected model image support (%s) before dispatching an image address', async (imageInput) => {
    const runtime = createCodexNativeAppServerSessionRuntime(createRuntime(createAgentInputFilesService({
      signal: new AbortController().signal, directory: '/workspace', sessionId: 'session-1',
    }), undefined, '/workspace', { id: 'provider-model', name: 'Provider model', capabilities: { imageInput } }), 'session-1');
    const sent = await runtime.send({ inputIds: ['remote-image'], input: { text: 'look', structuredInput: {
      v: 1, imageInputs: [{ id: 'remote', kind: 'image', url: 'https://example.test/image.png' }],
    } }, delivery: { kind: 'newTurn', turnId: 'turn-remote-image' } });
    if (imageInput === 'unsupported') {
      expect(sent).toMatchObject({
        status: 'rejected', retryable: false,
        diagnostic: { details: { failureCause: { code: MODEL_IMAGE_INPUT_UNSUPPORTED_CODE } } },
      });
      expect(clientState.readTurnInputs('turn/start')).toHaveLength(0);
    } else {
      expect(sent).toEqual({ status: 'admitted' });
      expect(clientState.readTurnInput('turn/start')).toContainEqual({ type: 'image', url: 'https://example.test/image.png' });
    }
  });

  it('forwards skill mentions, vendor plugin mentions and verified image attachments to turn/start', async () => {
    const runtime = createCodexNativeAppServerSessionRuntime(createRuntime(VERIFIED_INPUT_FILES), 'session-1');
    expect(runtime.runtimeCapabilities?.backend?.session?.media?.acceptsImageInput?.supported).toBe(true);

    await expect(runtime.send({
      inputIds: ['input-1'],
      input: { text: 'Use @gmail and $review', structuredInput: STRUCTURED_INPUT },
      delivery: { kind: 'newTurn', turnId: 'turn-1' },
    })).resolves.toEqual({ status: 'admitted' });

    expect(clientState.readTurnInput('turn/start')).toEqual([
      { type: 'text', text: 'Use @gmail and $review' },
      { type: 'mention', name: 'Gmail', path: 'plugin://gmail@openai-curated' },
      { type: 'skill', name: 'review', path: '/skills/review/SKILL.md' },
      { type: 'localImage', path: UPLOAD_PATH },
    ]);
  });

  it.each([
    { delivery: 'newTurn', method: 'turn/start', stale: 'removed' },
    { delivery: 'steer', method: 'turn/steer', stale: 'replaced' },
    { delivery: 'newTurn', method: 'turn/start', stale: 'legacy attachment replaced' },
  ] as const)('refuses a $stale managed upload after admission before $method', async ({ delivery, method, stale }) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-codex-stale-upload-'));
    const runtime = createCodexNativeAppServerSessionRuntime(createRuntime(createAgentInputFilesService({
      directory, signal: new AbortController().signal, sessionId: 'session-1',
    }), undefined, directory), 'session-1');
    try {
      const file = join(directory, UPLOAD_PATH);
      const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=', 'base64');
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, bytes);
      const upload = buildUploadedAttachment({
        id: 'admitted-upload', name: 'screenshot.png', path: UPLOAD_PATH, mimeType: 'image/png',
        sha256: createHash('sha256').update(bytes).digest('hex'),
        sizeBytes: bytes.length,
      });
      const meta = buildAttachmentMessageMeta([upload]);
      const allowedLocalImagePaths = await resolveTrustedSessionAttachmentLocalImagePaths({ cwd: directory, metadata: meta });
      expect(allowedLocalImagePaths.has(UPLOAD_PATH)).toBe(true);
      const admitted = admitSessionStructuredInputV1({ text: 'Inspect the upload', meta, admissionPolicy: { allowedLocalImagePaths } });
      const persisted = readAdmittedHappierStructuredInputV1FromMeta(JSON.parse(JSON.stringify(admitted.meta)));
      if (persisted.status !== 'admitted') throw new Error('The ordinary upload must be durably admissible');
      expect(persisted.structuredInput.imageInputs).toEqual([expect.objectContaining({ path: UPLOAD_PATH, sha256: upload.sha256 })]);
      const structuredInput = AgentRuntimeJsonValueSchema.parse(stale === 'legacy attachment replaced'
        ? { v: 1, attachments: persisted.structuredInput.imageInputs }
        : persisted.structuredInput);

      if (delivery === 'steer') {
        await expect(runtime.send({
          inputIds: ['primary'], input: { text: 'First prompt' },
          delivery: { kind: 'newTurn', turnId: 'turn-original' },
        })).resolves.toEqual({ status: 'admitted' });
      }

      if (stale === 'removed') {
        await rm(file);
      } else {
        const replacement = Buffer.from(bytes);
        replacement[replacement.length - 1] = replacement[replacement.length - 1]! ^ 0x01;
        await writeFile(file, replacement);
      }

      const deliveryTarget = { kind: delivery, turnId: delivery === 'steer' ? 'turn-original' : 'turn-stale' } as const;
      const result = await runtime.send({
        inputIds: ['stale-upload'], input: { text: admitted.text, structuredInput }, delivery: deliveryTarget,
      });
      expect({ result, requests: clientState.readTurnInputs(method) }).toEqual({
        result: expect.objectContaining({
          status: 'rejected', retryable: false, diagnostic: expect.objectContaining({ code: 'browser_media_unavailable' }),
        }),
        requests: [],
      });

      await writeFile(file, bytes);
      await expect(runtime.send({
        inputIds: ['restored-upload'], input: { text: admitted.text, structuredInput }, delivery: deliveryTarget,
      })).resolves.toEqual({ status: 'admitted' });
      expect(clientState.readTurnInput(method)).toContainEqual({ type: 'localImage', path: UPLOAD_PATH });
    } finally {
      await runtime.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('delivers the selected Skill body with the sentence once on an active turn', async () => {
    const runtime = createCodexNativeAppServerSessionRuntime(createRuntime(VERIFIED_INPUT_FILES), 'session-1');

    await expect(runtime.send({
      inputIds: ['input-1'],
      input: { text: 'first prompt' },
      delivery: { kind: 'newTurn', turnId: 'turn-1' },
    })).resolves.toEqual({ status: 'admitted' });

    await expect(runtime.send({
      inputIds: ['input-2'],
      input: { text: 'also look at $review', structuredInput: STRUCTURED_INPUT },
      delivery: { kind: 'steer', turnId: 'turn-1' },
    })).resolves.toEqual({ status: 'admitted' });

    const [steer] = clientState.readTurnInputs('turn/steer');
    // Managed Codex 0.180.0 expands a native Skill item at turn/start, but
    // only the text items carry its body to the model on turn/steer.
    const wire = steer as Array<{ type: string; text?: string }>;
    const modelText = wire.filter(item => item.type === 'text').map(item => item.text ?? '').join('\n');
    expect(modelText.split('also look at $review')).toHaveLength(2);
    expect(modelText.split(NATIVE_SKILL_BODY)).toHaveLength(2);
    expect(wire).toContainEqual({ type: 'mention', name: 'Gmail', path: 'plugin://gmail@openai-curated' });
    expect(wire).toContainEqual({ type: 'localImage', path: UPLOAD_PATH });
  });

  it('refuses a steer referencing a path outside the active Codex Skill catalog before reading it', async () => {
    const runtime = createCodexNativeAppServerSessionRuntime(createRuntime(), 'session-1');
    try {
      await expect(runtime.send({
        inputIds: ['input-1'],
        input: { text: 'first prompt' },
        delivery: { kind: 'newTurn', turnId: 'turn-1' },
      })).resolves.toEqual({ status: 'admitted' });

      const result = await runtime.send({
        inputIds: ['unlisted-skill'],
        input: { text: 'also look at $review', structuredInput: {
          v: 1,
          skillMentions: [{ id: 'review', name: 'review', path: '/private/unlisted.md' }],
        } },
        delivery: { kind: 'steer', turnId: 'turn-1' },
      });
      expect(result).toMatchObject({
        status: 'rejected', retryable: false, diagnostic: { code: 'codex_skill_input_unavailable' },
      });
      expect(clientState.readTurnInputs('turn/steer')).toEqual([]);
      expect(clientState.requests.some(entry => entry.method === 'fs/readFile')).toBe(false);
    } finally {
      await runtime.dispose();
    }
  });

  it('refuses unsupported image input instead of retrying a text-only turn', async () => {
    clientState.rejectStructuredTurnInput();
    const runtime = createCodexNativeAppServerSessionRuntime(createRuntime(VERIFIED_INPUT_FILES), 'session-1');

    await expect(runtime.send({
      inputIds: ['input-1'],
      input: { text: 'Use @gmail and $review', structuredInput: STRUCTURED_INPUT },
      delivery: { kind: 'newTurn', turnId: 'turn-1' },
    })).resolves.toMatchObject({ status: 'unsupported', diagnostic: {
      code: 'codex_send_unsupported', message: 'codex_image_input_unsupported',
      details: { providerErrorCode: -32602, method: 'turn/start', messageClass: 'JsonRpcApplicationError' },
    } });

    expect(clientState.readTurnInputs('turn/start')).toHaveLength(1);
  });

  it('refuses unsupported image input instead of retrying text-only steer', async () => {
    const runtime = createCodexNativeAppServerSessionRuntime(createRuntime(VERIFIED_INPUT_FILES), 'session-1');

    await expect(runtime.send({
      inputIds: ['input-1'],
      input: { text: 'first prompt' },
      delivery: { kind: 'newTurn', turnId: 'turn-1' },
    })).resolves.toEqual({ status: 'admitted' });

    clientState.rejectStructuredTurnInput();
    await expect(runtime.send({
      inputIds: ['input-2'],
      input: { text: 'also look at $review', structuredInput: STRUCTURED_INPUT },
      delivery: { kind: 'steer', turnId: 'turn-1' },
    })).resolves.toMatchObject({ status: 'unsupported', diagnostic: {
      code: 'codex_send_unsupported', message: 'codex_image_input_unsupported',
      details: { providerErrorCode: -32602, method: 'turn/steer', messageClass: 'JsonRpcApplicationError' },
    } });

    expect(clientState.readTurnInputs('turn/steer')).toHaveLength(1);
  });

  it('surfaces rejected skill and plugin input without sending a text-only new turn', async () => {
    clientState.rejectStructuredTurnInput();
    const runtime = createCodexNativeAppServerSessionRuntime(createRuntime(), 'session-1');
    const input = {
      v: 1,
      vendorPluginMentions: STRUCTURED_INPUT.vendorPluginMentions,
      skillMentions: STRUCTURED_INPUT.skillMentions,
    };

    await expect(runtime.send({
      inputIds: ['input-mentions'],
      input: { text: 'Use @gmail and $review', structuredInput: input },
      delivery: { kind: 'newTurn', turnId: 'turn-mentions' },
    })).resolves.toMatchObject({ status: 'unsupported', diagnostic: {
      code: 'codex_send_unsupported', message: 'codex_structured_input_rejected',
      details: { providerErrorCode: -32602, method: 'turn/start', messageClass: 'JsonRpcApplicationError' },
    } });
    expect(clientState.readTurnInputs('turn/start')).toEqual([[
      { type: 'text', text: 'Use @gmail and $review' },
      { type: 'mention', name: 'Gmail', path: 'plugin://gmail@openai-curated' },
      { type: 'skill', name: 'review', path: '/skills/review/SKILL.md' },
    ]]);
    await expect(runtime.send({
      inputIds: ['input-recovery'],
      input: { text: 'plain recovery' },
      delivery: { kind: 'newTurn', turnId: 'turn-recovery' },
    })).resolves.toEqual({ status: 'admitted' });
  });

  it('surfaces rejected skill and plugin input without sending a text-only steer', async () => {
    const runtime = createCodexNativeAppServerSessionRuntime(createRuntime(), 'session-1');
    await runtime.send({
      inputIds: ['input-primary'],
      input: { text: 'first prompt' },
      delivery: { kind: 'newTurn', turnId: 'turn-primary' },
    });
    clientState.rejectStructuredTurnInput();

    await expect(runtime.send({
      inputIds: ['input-mentions'],
      input: { text: 'Use @gmail and $review', structuredInput: {
        v: 1,
        vendorPluginMentions: STRUCTURED_INPUT.vendorPluginMentions,
        skillMentions: STRUCTURED_INPUT.skillMentions,
      } },
      delivery: { kind: 'steer', turnId: 'turn-primary' },
    })).resolves.toMatchObject({ status: 'unsupported', diagnostic: {
      code: 'codex_send_unsupported', message: 'codex_structured_input_rejected',
      details: { providerErrorCode: -32602, method: 'turn/steer', messageClass: 'JsonRpcApplicationError' },
    } });
    expect(clientState.readTurnInputs('turn/steer')).toEqual([[
      { type: 'text', text: 'Use @gmail and $review' },
      { type: 'mention', name: 'Gmail', path: 'plugin://gmail@openai-curated' },
      { type: 'text', text: expect.stringContaining(NATIVE_SKILL_BODY) },
    ]]);
    await expect(runtime.send({
      inputIds: ['input-recovery'],
      input: { text: 'plain recovery' },
      delivery: { kind: 'steer', turnId: 'turn-primary' },
    })).resolves.toEqual({ status: 'admitted' });
  });

  it('sends a text-only turn input when the runtime input carries no structured input', async () => {
    const runtime = createCodexNativeAppServerSessionRuntime(createRuntime(), 'session-1');

    await expect(runtime.send({
      inputIds: ['input-1'],
      input: { text: 'plain prompt' },
      delivery: { kind: 'newTurn', turnId: 'turn-1' },
    })).resolves.toEqual({ status: 'admitted' });

    expect(clientState.readTurnInput('turn/start')).toEqual([
      { type: 'text', text: 'plain prompt' },
    ]);
  });
});
