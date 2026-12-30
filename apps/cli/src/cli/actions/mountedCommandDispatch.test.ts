import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { listActionCliCommandDeclarations, projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Buffer } from 'node:buffer';
import nacl from 'tweetnacl';
import fastify from 'fastify';
import { createActionExecutor, deriveAccountMachineKeyFromRecoverySecret, sealEncryptedDataKeyEnvelopeV1, type ActionExecutorDeps } from '@happier-dev/protocol';
import { encodeBase64 } from '@/api/encryption';
import { ExternalActionRequestEnvelopeV2Schema, EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 } from '@happier-dev/protocol/actions/externalActionApi';
import { openExternalActionRequestV2, prepareExternalActionResponseV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { clientActionUnavailable, UiActionDispatchRequestV1Schema } from '@happier-dev/protocol/actions/clientDispatchV1';
import { SUPPORTER_CODE_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SignedRootActionExecuteRequestSchema } from '@/daemon/externalActions/signedRootActionControl';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createClientActionReverseDispatcher } from '@/session/actions/clientActionReverseDispatch';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { encryptSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import { configuration } from '@/configuration';

import { compileActionCliCommands, listCompiledActionCliCommands } from './compiledCommands';
import { compileActionCliFields } from './compileSingleCommand';
import { buildActionCliInvokeHelpModel } from './commandHelp';
import { runCompiledActionCliCommand } from './executeCommand';
import { projectActionCliHelpDeclaration } from './singleCommandHelp';

const { daemonPost, terminal } = vi.hoisted(() => ({
  daemonPost: vi.fn(), terminal: { isInteractiveTerminal: vi.fn(() => true), promptSecretInput: vi.fn() },
}));
// Only the HTTP crossing is substituted; both CLI and answering daemon retain
// the actual schema compiler, credential adapter, admission and executor.
vi.mock('@/daemon/controlHttp', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlHttp')>(), daemonPost,
}));
vi.mock('@/terminal/prompts/promptInput', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/terminal/prompts/promptInput')>(), ...terminal,
}));

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const storedSessionToken = (signInId: string) => `${encode({ alg: 'none', typ: 'JWT' })}.${encode({
  sub: 'account-a', session: 'stored-session-a', sid: signInId, tokenEpoch: 7,
  provenance: { v: 1, kind: 'account', authority: 'present_user' },
})}.signature`;
const credentials = { token: storedSessionToken('mounted-action'), encryption: null, credentialProvenance: 'stored_session' } as const;
const input = { scope: { serverId: 'home-a', accountId: 'account-a' }, ref: { kind: 'newSession', instanceId: 'composer-a' } };
const listed = { status: 'opened' };
const supporterCodeCommand = () => compileActionCliCommands(listActionCliCommandDeclarations()
  .filter(row => row.spec.id === SUPPORTER_CODE_APPLY_ACTION_ID_V1))[0];

afterEach(() => { daemonPost.mockReset(); terminal.promptSecretInput.mockReset(); process.exitCode = 0; });

describe('compiled mounted-client CLI command daemon ingress', () => {
  it('routes Supporter code from the hidden prompt through the same-Account daemon to exactly one connected App', async () => {
    const code = 'ab12'.repeat(8);
    const command = supporterCodeCommand();
    expect(command?.path).toEqual(['supporter', 'code', 'apply']);
    if (!command) throw new Error('Missing compiled Supporter code command');
    terminal.promptSecretInput.mockResolvedValue(code);
    const received: unknown[] = [];
    const observed: unknown[] = [];
    const daemon = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      clientActionExecute: createClientActionReverseDispatcher(() => ({
        hasConnectedClientRpcHandler: () => true,
        callConnectedClientRpc: async (_method, raw, options) => {
          expect(options.principalAccountId).toBe('account-a');
          const request = UiActionDispatchRequestV1Schema.parse(raw);
          expect(request.actionId).toBe(SUPPORTER_CODE_APPLY_ACTION_ID_V1);
          received.push(request.input);
          options.onIssued();
          return { ok: true, result: { v: 1, execution: { ok: true, result: { applied: true } } } };
        },
      })),
      observeActionExecution: observation => { observed.push(observation.input); },
    });
    daemonPost.mockImplementation(async (_path: string, raw: unknown) => {
      const request = SignedRootActionExecuteRequestSchema.parse(raw);
      return daemon.execute(request.actionId, request.input, {
        surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: request.actionRequestId,
        runtimeAccountId: 'account-a',
      });
    });
    const output = captureConsoleJsonOutput();
    try {
      const argv = [...command.path, '--json'];
      await runCompiledActionCliCommand({ command, argv,
        deps: {
          readCredentialsFn: async () => credentials,
          createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params,
            initialLiveDaemonTargetProbe: {
              serverId: configuration.activeServerId,
              target: { pid: 37, httpPort: 31256, accountId: 'account-a', machineId: 'machine-a' },
            },
            actionsSettingsProvider: createActionSettingsProvider(),
          }),
        },
      });
      expect(argv).not.toContain(code);
      expect(terminal.promptSecretInput).toHaveBeenCalledTimes(1);
      expect(daemonPost).toHaveBeenCalledTimes(1);
      expect(output.json()).toMatchObject({ ok: true, data: { applied: true } });
      expect(received).toEqual([{ code }]);
      expect(observed.length).toBeGreaterThan(0);
      expect(JSON.stringify({ observed, output: output.json() })).not.toContain(code);
    } finally { output.restore(); }
  });

  it('advertises the hidden terminal prompt and omits value-bearing input flags for Supporter code', () => {
    const command = supporterCodeCommand();
    if (!command) throw new Error('Missing compiled Supporter code command');
    const models = [projectActionCliHelpDeclaration(command).help, buildActionCliInvokeHelpModel({
      actionId: command.actionId,
      spec: command.spec,
      definition: actionSpecToActionDefinitionV1(command.spec, { surface: 'cli' }),
      fields: compileActionCliFields(command.spec).fields,
    })];
    for (const help of models) {
      expect(help.cliOptions.map(row => row.label)).not.toContain('--input-json <json>');
      expect(help.options.some(row => row.label.startsWith('--code'))).toBe(false);
      expect(help.notes).toEqual(expect.arrayContaining([expect.stringMatching(/hidden.*prompt/i)]));
    }
  });

  it.each([['--code', 'ab12'.repeat(8)], ['--input-json', JSON.stringify({ code: 'ab12'.repeat(8) })]])(
    'refuses a Supporter credential supplied via %s before invoking the App', async (flag, value) => {
      const command = supporterCodeCommand();
      if (!command) throw new Error('Missing compiled Supporter code command');
      const output = captureConsoleJsonOutput();
      try {
        await runCompiledActionCliCommand({ command, argv: [...command.path, flag, value, '--json'] });
        expect(output.json()).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(JSON.stringify(output.json())).not.toContain('ab12'.repeat(8));
        expect(terminal.promptSecretInput).not.toHaveBeenCalled();
        expect(daemonPost).not.toHaveBeenCalled();
      } finally { output.restore(); }
    },
  );

  it('passes code-free entry through a Session shell without a credential prompt', async () => {
    const command = supporterCodeCommand();
    if (!command) throw new Error('Missing compiled Supporter code command');
    const callSession = vi.fn(async () => ({ ok: true as const, result: { opened: true } }));
    const output = captureConsoleJsonOutput();
    try {
      await runCompiledActionCliCommand({ command, argv: [...command.path, '--json'], deps: {
        hasSessionMcpContextFn: () => true,
        executeSessionMcpActionFn: callSession,
      } });
      expect(callSession).toHaveBeenCalledExactlyOnceWith(SUPPORTER_CODE_APPLY_ACTION_ID_V1, {}, expect.anything());
      expect(terminal.promptSecretInput).not.toHaveBeenCalled();
      expect(output.json()).toMatchObject({ ok: true, data: { opened: true } });
    } finally { output.restore(); }
  });

  it.each(['e2ee', 'plain'] as const)('admits ordinary %s CLI Session input while the live runner is idle', async mode => {
    const sessionId = 'c123456789012345678901234';
    const app = fastify();
    const ingressDiagnostics: unknown[] = [];
    app.addHook('onError', async (_request, _reply, error) => { ingressDiagnostics.push(error.message); });
    const secret = new Uint8Array(32).fill(7);
    const dataKey = new Uint8Array(32).fill(19);
    const publicKey = nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey;
    const dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey, recipientPublicKey: publicKey,
      randomBytes: length => new Uint8Array(length).fill(11),
    }));
    const sessionCredentials = {
      ...credentials,
      token: storedSessionToken(`mounted-idle-input-${mode}`),
      encryption: mode === 'e2ee' ? { type: 'legacy' as const, secret } : null,
    };
    const metadata = { machineId: 'machine-a', path: '/workspace', flavor: 'claude' };
    app.get('/v1/account/encryption', async () => ({ mode, updatedAt: 1 }));
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode }));
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: createSessionRecordFixture({
      id: sessionId, active: true, encryptionMode: mode, dataEncryptionKey: mode === 'e2ee' ? dataEncryptionKey : null,
      metadata: mode === 'e2ee'
        ? encryptSessionPayload({ ctx: { encryptionKey: dataKey, encryptionVariant: 'dataKey' }, payload: metadata })
        : JSON.stringify(metadata),
      latestTurnId: 'settled-turn', latestTurnStatus: 'completed',
    }) }));
    const httpAdmitted: unknown[] = [];
    app.post(`/v2/sessions/${sessionId}/pending`, async request => {
      const body = request.body as { localId: string; requestedAction: unknown };
      httpAdmitted.push(body);
      return { didWrite: true, pending: { localId: body.localId }, requestedAction: body.requestedAction };
    });
    const admitted: unknown[] = [];
    const daemon = createCliActionExecutorFromCredentials({ credentials: sessionCredentials,
      actionsSettingsProvider: createActionSettingsProvider(),
      machineAdmissionTransport: async request => {
        admitted.push(request);
        return { status: 'accepted', localId: request.localId };
      },
    });
    // Live Sessions receive protected input through the current Account HTTP
    // ingress, not the retired own-daemon signed-root shortcut. Substitute
    // only that remote service; use its real request/response crypto codecs.
    app.post(`${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}session.message.send`, async request => {
      const envelope = ExternalActionRequestEnvelopeV2Schema.parse(request.body);
      const binding = { serverIdentityId: 'srv_home_identity_a', accountId: 'account-a',
        authentication: { kind: 'account' as const, tokenEpoch: 7 },
        actionId: 'session.message.send' as const, requestId: envelope.requestId,
        target: { kind: 'session' as const, sessionId } };
      const material = { type: 'dataKey' as const, machineKey: deriveAccountMachineKeyFromRecoverySecret(secret) };
      const opened = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding, material });
      expect(opened).not.toBeNull();
      const execution = await daemon.execute('session.message.send', opened!.input, {
        surface: 'cli', authority: 'present_user', actionRequestId: envelope.requestId,
      });
      ingressDiagnostics.push(execution);
      return prepareExternalActionResponseV2({ binding, request: envelope, execution, material,
        executedMachineId: 'machine-a',
        randomBytes: length => new Uint8Array(length).fill(13) }).response;
    });
    daemonPost.mockImplementation(async (_path: string, raw: unknown) => {
      const request = SignedRootActionExecuteRequestSchema.parse(raw);
      return await daemon.execute(request.actionId, request.input, {
        surface: 'cli', authority: 'present_user', actionRequestId: request.actionRequestId,
      });
    });
    const command = listCompiledActionCliCommands().find(row => row.actionId === 'session.message.send')!;
    const output = captureConsoleJsonOutput();
    try {
      const origin = await app.listen({ host: '127.0.0.1', port: 0 });
      await runWithServerHttpBaseUrl(origin, () => runCompiledActionCliCommand({ command,
        argv: [...command.path, sessionId, 'Reply only FX16', '--local-id', 'fx16-idle-input', '--json'],
        deps: { readCredentialsFn: async () => sessionCredentials,
          createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params,
            serverIdentityId: 'srv_home_identity_a',
            actionsSettingsProvider: createActionSettingsProvider(),
          }),
        },
      }));
      const result = output.json();
      expect(result, JSON.stringify({ result, ingressDiagnostics })).toMatchObject({ ok: true, data: { sessionId, localId: 'fx16-idle-input' } });
      // This terminal has no daemon of its own running, so it hands the message to the Home itself in both modes.
      expect(httpAdmitted).toEqual([expect.objectContaining({ localId: 'fx16-idle-input' })]);
      expect(httpAdmitted[0]).not.toHaveProperty('targetMachineId');
      expect(JSON.stringify(httpAdmitted).includes('Reply only FX16')).toBe(mode === 'plain');
      expect(admitted).toEqual([]);
      expect(daemonPost).not.toHaveBeenCalled();
    } finally { output.restore(); await app.close(); }
  });
  it.each([true, false])('preserves the answering daemon result with mounted owner=%s', async (mounted) => {
    const daemon = createActionExecutor({ clientActionExecute: async ({ actionId }) => mounted
      ? { ok: true, result: listed } : clientActionUnavailable(actionId),
    } satisfies Partial<ActionExecutorDeps> as ActionExecutorDeps);
    daemonPost.mockImplementation(async (_path: string, raw: unknown) => {
      const request = SignedRootActionExecuteRequestSchema.parse(raw);
      return await daemon.execute(request.actionId, request.input, {
        surface: 'cli', authority: 'present_user', actionRequestId: request.actionRequestId,
      });
    });
    const command = listCompiledActionCliCommands().find(row => row.actionId === 'composer.attachments.pick')!;
    const output = captureConsoleJsonOutput();
    try {
      await runCompiledActionCliCommand({ command,
        argv: [...command.path, '--input-json', JSON.stringify(input), '--json'],
        deps: {
          readCredentialsFn: async () => credentials,
          createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params,
            initialLiveDaemonTargetProbe: {
              serverId: configuration.activeServerId,
              target: { pid: 37, httpPort: 31256, accountId: 'account-a', machineId: 'machine-a' },
            },
            actionsSettingsProvider: createActionSettingsProvider(),
          }),
        },
      });
      expect(daemonPost).toHaveBeenCalledOnce();
      expect(output.json()).toMatchObject(mounted
        ? { ok: true, data: listed }
        : { ok: false, error: { code: 'unavailable' } });
    } finally { output.restore(); }
  });
});
