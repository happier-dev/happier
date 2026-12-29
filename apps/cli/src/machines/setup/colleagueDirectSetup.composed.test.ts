// First: it replaces this computer's key storage for every module loaded after it.
import { exercisePublicPackagePlanApply, withNativeConfirmation } from '@/testkit/machines/nativeSoftwareInstallFlow';
import '../../../../ui/sources/dev/vitestSetup';
import { prepareMachineSetupSourcesAdditionApplyInput } from '../../../../ui/sources/components/settings/machines/managed/machineSetupApply';
import { installationRecipientAnswerFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema,
  projectExternalActionDeploymentPreparationEnvelopeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { updateMachineOwnerShareStatementV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import { MachineSetupApplyInputV1Schema, MachineSetupPlanResultV1Schema,
  type MachineSetupApplyInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealAccountSettingsV2RawContent } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { dispatchOriginalAccountAction } from '@/api/externalActionExecutionAuthorization';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { nativeTerminal } from '@/testkit/machines/nativeSoftwareOs';
import { createMachineSetupEffectPlan } from '@happier-dev/cli-common/machineSetup';
import { answerOtherComputerSignIn } from '@/testkit/http/otherComputerSignIn';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';

type Fixture = Parameters<NonNullable<Parameters<typeof exercisePublicPackagePlanApply>[2]>>[0];
type AccountChannel = Parameters<NonNullable<Parameters<typeof exercisePublicPackagePlanApply>[2]>>[2];
type SetupActionId = 'machines.setup.plan' | 'machines.setup.apply';
const homeId = 'srv_home';
const guest = 'guest';
const reviewedScript = 'printf REVIEWED';

afterEach(() => { vi.restoreAllMocks(); nativeTerminal.onLaunch = undefined; });

/** Alice's computer, shared with a guest. Both people's Home requests are answered here; the guest's request, the
 * receiving computer, its Setup and the script are the real ones. */
async function shareWithGuest(fixture: Fixture, channel: AccountChannel, role: 'use' | 'manage') {
  // The fixture's own listeners answer Alice's connections only; the guest's stays silent, as a Home's without news.
  const forAlice = channel.server.sockets.listeners('connection');
  channel.server.sockets.removeAllListeners('connection');
  channel.server.on('connection', peer => {
    if (readAccountIdFromToken(String(peer.handshake.auth.token)) !== guest) for (const listener of forAlice) listener(peer);
  });
  const mode = fixture.accountEncryptionMode;
  const machineId = fixture.machine.id;
  const machineKey = new Uint8Array(32).fill(51);
  const credentials: StoredCredentials = { credentialProvenance: 'stored_session',
    token: `header.${Buffer.from(JSON.stringify({ sub: guest, tokenEpoch: 0,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`,
    encryption: mode === 'plain' ? null : { type: 'dataKey', machineKey,
      publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey, contentRoot: new Uint8Array(32).fill(52) } };
  const currentness = { ...await createAccountSealCurrentnessFixture(credentials, homeId), mode, version: 1, updatedAt: 1 };
  const owner = fixture.credentials.encryption;
  if (owner?.type === 'dataKey') {
    if (!owner.contentRoot) throw new Error('Expected the owner content root');
    const saved = () => ({ metadata: { ...fixture.machine.metadata }, metadataVersion: fixture.machine.metadataVersion });
    expect(await updateMachineOwnerShareStatementV1({
      identity: { accountId: 'alice', homeId, machineId, installationId: fixture.installation.installationId },
      contentRoot: owner.contentRoot, randomBytes, change: { principal: { kind: 'account', accountId: guest }, role },
      port: { read: async () => ({ status: 'ready', ...saved() }),
        compareAndSwap: async next => {
          Object.assign(fixture.machine, { metadata: next.metadata, metadataVersion: next.expectedMetadataVersion + 1 });
          return { status: 'applied', ...saved() };
        } } })).toBe('applied');
  }

  const isGuest = (headers: unknown) => {
    const all = Object.fromEntries(Object.entries(headers && typeof headers === 'object' ? headers : {}).map(([name, value]) => [name.toLowerCase(), value]));
    return readAccountIdFromToken(String(all.authorization ?? '').replace(/^Bearer /u, '')) === guest
      || String(all[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER.toLowerCase()] ?? '').startsWith('guest-');
  };
  const readHome = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, options) => {
    if (isGuest(options?.headers)) {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: guest } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (/\/v[12]\/account\/settings$/u.test(path)) return { status: 200, data: { version: 1, content: sealAccountSettingsV2RawContent({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), credentials, raw: {},
        envelopeKind: mode === 'plain' ? 'plain' : 'encrypted', randomBytes }) } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
      if (path === `/v1/machines/${machineId}` || path === '/v1/machines') {
        const machine = { ...fixture.readHomeMachine(), accessClass: 'full', access: { custodian: { accountId: 'alice', displayName: 'Alice' },
          role, resourceMode: mode, accessState: 'ready' } };
        return { status: 200, data: path === '/v1/machines' ? [machine] : { machine } };
      }
    }
    return readHome(url, options);
  });
  const workflowStarts: string[] = [];
  const postHome = vi.mocked(axios.post).getMockImplementation()!;
  vi.mocked(axios.post).mockImplementation(async (url, body, options) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/workflows/runs/storage') workflowStarts.push(String(body && typeof body === 'object' && 'operation' in body ? body.operation : ''));
    if (path === `/v1/machines/${machineId}/admission/verify`) return { status: 200, data: { v: 1, ok: true } };
    if (!isGuest(options?.headers)) return postHome(url, body, options);
    const signIn = answerOtherComputerSignIn(String(url), body, { headers: options?.headers });
    if (signIn) return signIn;
    if (path.endsWith('/verify')) return { status: 200, data: { ok: true } };
    const actionId = /^\/v1\/actions\/(machines\.setup\.(?:plan|apply))(?:\/execution-authorization)?$/u.exec(path)?.[1] as SetupActionId | undefined;
    if (!actionId) return postHome(url, body, options);
    const signed = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
    const envelope = ExternalActionRequestEnvelopeSchema.parse(signed.success ? signed.data.envelope : body);
    const deploymentPreparationAdmission = projectExternalActionDeploymentPreparationEnvelopeAdmissionV1({ actionId, envelope });
    const authorization = (signed.success ? signed.data.executionAuthorization : undefined)
      ?? ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `guest-${envelope.requestId}`, binding: {
        accountId: guest, custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId,
        machineId, installationId: fixture.installation.installationId, admittedMachineRole: role, accountEncryptionMode: mode,
        actionId, requestId: envelope.requestId, target: envelope.target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        ...(envelope.v === 2 && envelope.machineRuntimeDemand !== undefined ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
        ...(deploymentPreparationAdmission ? { deploymentPreparationAdmission } : {}) } });
    if (path.endsWith('/execution-authorization')) return { status: 200, data: { ...authorization,
      installationRecipient: installationRecipientAnswerFixture(fixture.pair, fixture.installation.installationId) } };
    return { status: 200, data: await fixture.receive({ actionId, envelope, authorization }) };
  });

  const execute = (actionId: SetupActionId, input: object, requestId: string) => {
    const { presentUserConfirmation } = withNativeConfirmation(actionId, input, { surface: 'ui', actionRequestId: requestId,
      signal: new AbortController().signal, runtimeAccountId: guest, serverIdentityId: homeId, externalActionTarget: { kind: 'machine', machineId } });
    return dispatchOriginalAccountAction({ actionId, input, requestId, credentials, authority: 'present_user',
      serverHttpBaseUrl: configuration.apiServerUrl, serverIdentityId: homeId, target: { kind: 'machine', machineId },
      invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user',
        ...(presentUserConfirmation ? { presentUserConfirmation } : {}) } });
  };
  const readOperation = async (result: unknown, reader = guest) => {
    const { operationId } = result as { operationId: string };
    const context = fixture.context('machines.setup.apply');
    return ActionOperationGetV1ResponseSchema.parse(await fixture.operations.handlers.getV2({ operationId, waitForTerminal: true },
      { ...context, machineAdmission: { ...context.machineAdmission!, actorAccountId: reader } }));
  };
  // The terminal is the system boundary: each script launched there ends at once.
  nativeTerminal.launches.length = 0;
  nativeTerminal.onLaunch = () => queueMicrotask(() => nativeTerminal.exit?.(0));
  const review = async (requestId: string, sources: unknown = [{ kind: 'direct', setup: { scripts: [{ body: reviewedScript, affects: 'none' }] } }]): Promise<MachineSetupApplyInputV1> => {
    const planned = await execute('machines.setup.plan', { homeId, machineId, sources, mode: 'effects' }, requestId);
    if (!planned?.ok) throw new Error(`The guest's Plan failed: ${JSON.stringify(planned)}`);
    const plan = MachineSetupPlanResultV1Schema.parse(planned.result);
    return MachineSetupApplyInputV1Schema.parse({ homeId, machineId, targets: [{ homeId, machineId, desiredRevision: plan.desiredRevision,
      sources: plan.sources, exclusions: plan.exclusions, recipePlans: plan.recipePlans ?? [] }] });
  };
  return { machineId, execute, review, readOperation, workflowStarts,
    readLaunchedScripts: () => nativeTerminal.launches.map(launch => launch.args.at(-1)) };
}

const onSharedComputer = (mode: 'plain' | 'e2ee', role: 'use' | 'manage',
  use: (shared: Awaited<ReturnType<typeof shareWithGuest>>, fixture: Fixture) => Promise<void>) =>
  exercisePublicPackagePlanApply('native-confirm', false, async (fixture, _addRoot, channel) => use(await shareWithGuest(fixture, channel, role), fixture),
    undefined, undefined, mode);

describe.runIf(process.platform === 'linux')('Setup a guest applies on a computer shared with them', () => {
  it.each(['e2ee', 'plain'] as const)('runs the reviewed script once for a guest who may manage it (%s)', async mode => {
    await onSharedComputer(mode, 'manage', async (shared, fixture) => {
      let planRequest = 0;
      const prepared = await prepareMachineSetupSourcesAdditionApplyInput({
        executeAction: async (actionId, input) => {
          if (actionId !== 'machines.setup.plan' || typeof input !== 'object' || input === null)
            throw new Error('Expected the App to ask the same computer for its Setup Plan');
          const response = await shared.execute(actionId, input, `app-plan-${++planRequest}`);
          if (!response) throw new Error('The receiving computer did not reply');
          return response;
        },
        context: { surface: 'ui', serverId: homeId, expectedAccountId: guest },
        homeId, machineId: shared.machineId, isCurrent: () => true,
        sources: [{ kind: 'direct', setup: { scripts: [{ body: reviewedScript, affects: 'none' }] } }],
      });
      expect(prepared).toMatchObject({ ok: true, sourcePresentations: [{ scripts: [{ body: reviewedScript }] }] });
      if (!prepared?.ok) throw new Error('The App could not prepare the Apply');
      const input = prepared.input;
      const applied = await shared.execute('machines.setup.apply', input, 'guest-apply');
      expect(applied, JSON.stringify(applied)).toMatchObject({ ok: true, result: { operationId: expect.any(String) } });
      if (!applied?.ok) return;
      // The guest reads their own result; the computer's owner doesn't get it.
      expect(await shared.readOperation(applied.result)).toMatchObject({ kind: 'found', operation: { state: 'succeeded',
        scope: { accountId: guest, machineId: shared.machineId } } });
      expect((await shared.readOperation(applied.result, 'alice')).kind).not.toBe('found');
      expect(shared.readLaunchedScripts()).toEqual([reviewedScript]);
      expect(shared.workflowStarts).toEqual([]);
      // Sent again, the same request returns the same work. A new request with the used review is outdated.
      expect(await shared.execute('machines.setup.apply', input, 'guest-apply')).toMatchObject({ ok: true, result: applied.result });
      const outdated = await shared.execute('machines.setup.apply', input, 'guest-apply-again');
      expect(JSON.stringify(outdated?.ok ? await shared.readOperation(outdated.result) : outdated)).toContain('plan_changed');
      expect(shared.readLaunchedScripts()).toEqual([reviewedScript]);
      const reopened = await fixture.client.getMachineSetupDesiredSnapshot();
      expect(reopened).toMatchObject({ status: 'ready', policy: { sources: [
        { kind: 'direct', setup: { scripts: [{ body: reviewedScript }] } },
      ] } });
      const settled = await shared.readOperation(applied.result);
      if (settled.kind !== 'found') throw new Error('Expected the settled guest operation');
      expect(settled.operation).toMatchObject({ state: 'succeeded', domainRef: { kind: 'machineSetup' } });
      expect(JSON.stringify(settled.operation)).not.toContain(reviewedScript);
      expect(fixture.rootLaunches).toEqual([]);
    });
  }, 120_000);

  it('runs a reviewed script sent without the list of left-out items', async () => {
    await onSharedComputer('e2ee', 'manage', async shared => {
      const { targets: [target], ...input } = await shared.review('guest-plan');
      if (!target) throw new Error('Expected the reviewed target');
      const { exclusions: _exclusions, ...sent } = target;
      const applied = await shared.execute('machines.setup.apply', { ...input, targets: [sent] }, 'guest-apply');
      if (!applied?.ok) throw new Error(`The guest's Apply failed: ${JSON.stringify(applied)}`);
      expect(await shared.readOperation(applied.result)).toMatchObject({ kind: 'found', operation: { state: 'succeeded' } });
      expect(shared.readLaunchedScripts()).toEqual([reviewedScript]);
    });
  }, 120_000);

  it.each([false, true])('installs only the software steps this computer planned itself (changed on the way: %s)', async changed => {
    await onSharedComputer('e2ee', 'manage', async (shared, fixture) => {
      const input = await shared.review('guest-plan', fixture.sources);
      const applied = await shared.execute('machines.setup.apply', !changed ? input : { ...input, targets: input.targets.map(target => ({ ...target,
        recipePlans: target.recipePlans.map(entry => {
          const { v: _version, planDigest: _digest, ...contents } = entry.plan;
          return { ...entry, plan: createMachineSetupEffectPlan({ ...contents,
            steps: [...contents.steps, { id: 'unreviewed-script', kind: 'script', shell: 'sh', body: 'true\n' }],
            nativeFacts: [...contents.nativeFacts, { stepId: 'unreviewed-script', status: 'drifted', facts: {} }] }) };
        }) })) }, 'guest-apply');
      if (!applied?.ok) throw new Error(`The guest's Apply failed: ${JSON.stringify(applied)}`);
      expect(await shared.readOperation(applied.result)).toMatchObject({ operation: changed
        ? { state: 'failed', error: { errorCode: 'plan_changed' } } : { state: 'succeeded' } });
      expect((await fixture.readInstalled()).installed).toBe(!changed);
      expect(fixture.rootLaunches).toHaveLength(changed ? 0 : 1);
    });
  }, 120_000);

  it('refuses what a guest may not apply directly before anything runs', async () => {
    await onSharedComputer('e2ee', 'manage', async shared => {
      const input = await shared.review('guest-plan');
      const [target] = input.targets;
      if (!target) throw new Error('Expected the reviewed target');
      const [source] = target.sources;
      if (source?.kind !== 'direct') throw new Error('Expected the direct source');
      const refused: Record<string, unknown> = {};
      const attempt = async (what: string, change: object) => {
        const result = await shared.execute('machines.setup.apply', { ...input, targets: [{ ...target, ...change }] }, `guest-${what}`);
        refused[what] = result?.ok ? await shared.readOperation(result.result) : result?.errorCode;
      };
      await attempt('app', { sources: [{ kind: 'direct', setup: { items: [{ kind: 'app', authoredKey: 'app', definition: {
        name: 'App', project: { kind: 'existing', projectSourceId: 'project' }, definition: { from: 'catalogApp',
          templateRef: { sourceId: 'apps', itemId: 'app', version: '1', ref: { kind: 'version', version: '1' } } }, bindings: [] } }] } }] });
      await attempt('private preset', { sources: [{ kind: 'accountPresetOpaque', presetId: 'saved', presetRevision: 1,
        setupRevision: 1, contentEncryptionMode: 'e2ee' }, source] });
      await attempt('saved secret', { sources: [{ ...source, setup: { ...source.setup,
        secretRefs: { v: 1, bindings: { TOKEN: { ref: 'personal:guest-secret' } } } } }] });
      await attempt('another computer', { machineId: 'other-machine' });
      // The Home stand-in has no Project or preset, so those two end at their own reads.
      expect(refused).toEqual({ app: 'home_unreachable', 'private preset': 'machine_setup_request_failed',
        'saved secret': 'content_unavailable', 'another computer': 'content_unavailable' });
      expect(shared.readLaunchedScripts()).toEqual([]);
    });
  }, 120_000);

  it('refuses a guest who may only use the computer', async () => {
    await onSharedComputer('e2ee', 'use', async (shared, fixture) => {
      const input = MachineSetupApplyInputV1Schema.parse({ homeId, machineId: shared.machineId, targets: [{ homeId, machineId: shared.machineId,
        desiredRevision: 0, sources: [{ kind: 'direct', setup: { scripts: [{ body: 'true', affects: 'none' }] } }], exclusions: [], recipePlans: [] }] });
      expect(await shared.execute('machines.setup.apply', input, 'guest-apply')).toMatchObject({ ok: false, errorCode: 'content_unavailable' });
      expect(shared.readLaunchedScripts()).toEqual([]);
      expect(fixture.rootLaunches).toEqual([]);
    });
  }, 120_000);
});
