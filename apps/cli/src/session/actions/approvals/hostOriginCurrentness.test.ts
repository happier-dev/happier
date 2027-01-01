import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApprovalExecutionOriginV1, classifyApprovalExecutionOriginCurrentness } from '@happier-dev/protocol/actions/actionExecutor';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createHostApprovalOriginCurrentness } from './hostOriginCurrentness';

afterEach(() => { vi.restoreAllMocks(); });

describe('createHostApprovalOriginCurrentness', () => {
  it('preserves the Home retry delay on a rate-limited Team credential approval', async () => {
    const actionId = 'teams.credentials.delete';
    const actionArgs = { resourceId: 'c71810d6-0873-401f-9cad-e93a0981e677', expectedRevision: 3 };
    const origin = buildApprovalExecutionOriginV1({ actionId, input: actionArgs, targetSessionId: null, context: {
      surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home-profile',
      serverIdentityId: 'srv_home', runtimeAccountId: 'account-1', actionRequestId: 'withdrawal-1',
    } });
    if (!origin) throw new Error('Owner approval origin was unavailable');
    const request = ApprovalRequestV2Schema.parse({
      v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'system' }, requestedSurface: 'cli',
      actionId, actionArgs, summary: 'Remove Team credential',
      decision: { kind: 'approve', decidedAtMs: 2 }, approval: { flow: 'deferred', result: 'required' },
      executionOriginV1: origin,
    });
    const claims = Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url');
    const token = `e30.${claims}.sig`;
    const serverApiUrl = 'https://home.example';
    const isCurrent = createHostApprovalOriginCurrentness({
      credentials: { token, encryption: { type: 'dataKey', machineKey: new Uint8Array(32), publicKey: new Uint8Array(32) } },
      serverId: 'home-profile', serverApiUrl,
      resolveServerFeaturesSnapshot: () => fetchServerFeaturesSnapshot({ token, serverUrl: serverApiUrl, fetchImpl: async (url, init) => {
        expect(String(url)).toBe('https://home.example/v1/features/authenticated');
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`);
        return new Response(null, { status: 429, headers: { 'Retry-After': '4' } });
      } }),
    });

    await expect(classifyApprovalExecutionOriginCurrentness({
      check: reportStale => isCurrent({ origin, request, reportStale }),
    })).resolves.toMatchObject({
      status: 'read_failed',
      failure: { errorCode: 'rate_limited', details: { retryAfterMs: 4_000 } },
      error: { effectAttempted: false },
    });
  });

  it('keeps an approved host child step of a signed Account root current under its own Action and operands', async () => {
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(41));
    const target = { kind: 'machine' as const, machineId: 'controller' };
    // A signed HTTP Second opinion root; its discussion.create step needed its own approval.
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-root-proof', binding: {
      serverIdentityId: 'srv_home', accountId: 'account-1', custodianAccountId: 'account-1',
      machineId: 'controller', installationId: 'controller-installation', actionId: 'discussion.second_opinion.start',
      authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
      requestId: 'second-opinion-root', requestEnvelopeDigest: 'c'.repeat(43), target,
    } });
    const childInput = { title: 'Second opinion', localId: 'creation-1' };
    const origin = buildApprovalExecutionOriginV1({ actionId: 'discussion.create', input: childInput, targetSessionId: null,
      hostChild: true, context: {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home-profile',
        serverIdentityId: 'srv_home', runtimeAccountId: 'account-1', actionRequestId: 'second-opinion-child',
        externalActionTarget: target, externalActionExecutionAuthorization: authorization,
        signExternalActionApprovalInput: ({ actionId, input, target: signedTarget }) => signExternalActionApprovalInputV1({
          authorizationToken: authorization.token, actionId, input, target: signedTarget, privateKey: keys.secretKey }),
      } });
    if (!origin) throw new Error('Signed host child approval origin was unavailable');
    const approvedChild = (actionArgs: Readonly<Record<string, unknown>>) => ApprovalRequestV2Schema.parse({
      v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'system' }, requestedSurface: 'ui',
      actionId: 'discussion.create', actionArgs, summary: 'Create discussion',
      decision: { kind: 'approve', decidedAtMs: 2 }, approval: { flow: 'deferred', result: 'optional' },
      executionOriginV1: origin,
    });
    // Only the Home's installed-Machine publication is substituted; origin
    // schema, installation signature and Account binding stay real.
    let machineAnswer: Readonly<{ status?: number; unreachable?: true; installationId?: string | null; replacedByMachineId?: string }> = {};
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      expect(url).toBe('https://home.example/v1/machines/controller');
      if (machineAnswer.unreachable) throw new Error('connect ECONNREFUSED');
      return { status: machineAnswer.status ?? 200, data: { machine: { id: 'controller', managedMachineRef: null, active: true, revokedAt: null,
        replacedByMachineId: machineAnswer.replacedByMachineId ?? null, kind: 'persistent',
        installationId: machineAnswer.installationId === undefined ? 'controller-installation' : machineAnswer.installationId,
        installationPublicKey: encodeBase64(keys.ed25519PublicKey, 'base64'), installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64url') } } };
    });
    const payload = Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url');
    const stale: string[] = [];
    const isCurrent = createHostApprovalOriginCurrentness({
      credentials: { token: `e30.${payload}.sig`, encryption: { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(7), publicKey: new Uint8Array(32).fill(8) } },
      serverId: 'home-profile', serverApiUrl: 'https://home.example',
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated',
        features: { capabilities: { serverIdentity: { serverIdentityId: 'srv_home' } } } }) as never,
    });
    const check = (actionArgs: Readonly<Record<string, unknown>>) => isCurrent({
      request: approvedChild(actionArgs), origin, reportStale: reason => { stale.push(reason); } });

    await expect(check(childInput)).resolves.toBe(true);
    // The installation signature binds the child's exact operands.
    await expect(check({ ...childInput, title: 'Another discussion' })).resolves.toBe(false);
    expect(stale).toEqual(['credential_changed']);
    // Reinstalled under its own row or under a new one: the installation that signed this is gone for good.
    for (const reinstalled of [{ installationId: 'new-installation' }, { replacedByMachineId: 'controller-2' }]) {
      machineAnswer = reinstalled; stale.length = 0;
      await expect(check(childInput)).resolves.toBe(false);
      expect(stale).toEqual(['credential_changed']);
    }
    // A Home that can't answer says nothing about the computer, so the approval isn't called out of date.
    for (const noAnswer of [{ status: 503 }, { status: 401 }, { installationId: null }, { unreachable: true as const }]) {
      machineAnswer = noAnswer; stale.length = 0;
      expect(await classifyApprovalExecutionOriginCurrentness({ check: reportStale => isCurrent({
        request: approvedChild(childInput), origin, reportStale }) }), JSON.stringify(noAnswer)).toMatchObject({ status: 'read_failed' });
    }
    machineAnswer = {};
    await expect(check(childInput)).resolves.toBe(true);
  });

  it('keeps an approved Session start current only at the depth the computer signed', async () => {
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(42));
    const actionId = 'session.spawn_new';
    const caller = { kind: 'session', sessionId: 'parent-1', starterDepth: 0, turnDepth: 0 } as const;
    const target = { kind: 'machine' as const, machineId: 'controller' };
    // A guest's own App starts this Session after the approval. The Home's authorization already names the depth;
    // the approval's own copy must be signed all the same.
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-start-proof', binding: {
      serverIdentityId: 'srv_home', accountId: 'account-1', custodianAccountId: 'owner-1',
      machineId: 'controller', installationId: 'controller-installation', actionId,
      authentication: { kind: 'terminal', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
      requestId: 'session-start', requestEnvelopeDigest: 'c'.repeat(43), target,
      sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn-1', callerPermissionMode: 'default',
        requestId: 'session-start', agentStartAdmission: { workDepth: 1 } },
      sessionActionSource: { machineId: 'controller', installationId: 'controller-installation' },
    } });
    const actionArgs = { executionTarget: { serverId: 'home-profile', machineId: 'controller' }, directory: '/workspace/project',
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      initialInput: { text: 'Check the sale page.' }, creationKey: 'child-1' };
    const origin = buildApprovalExecutionOriginV1({ actionId, input: actionArgs, targetSessionId: null, context: {
      surface: 'agent', authority: 'account_automation', actionCaller: caller, callerPermissionMode: 'default',
      defaultSessionId: caller.sessionId, agentStartWorkDepth: 1,
      sessionInputSource: { sourceSessionId: caller.sessionId, sourceTurnId: 'turn-1', via: 'action' },
      serverId: 'home-profile', serverIdentityId: 'srv_home', runtimeAccountId: 'account-1', actionRequestId: 'session-start',
      externalActionTarget: target, externalActionExecutionAuthorization: authorization,
      signExternalActionApprovalInput: ({ actionId, input, target: signedTarget }) => signExternalActionApprovalInputV1({
        authorizationToken: authorization.token, actionId, input, target: signedTarget, privateKey: keys.secretKey }),
    } });
    if (!origin) throw new Error('Signed Session start approval origin was unavailable');
    expect(origin.agentStartWorkDepth).toBe(1);
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { machine: { id: 'controller', managedMachineRef: null, active: true,
      revokedAt: null, replacedByMachineId: null, kind: 'persistent', installationId: 'controller-installation',
      installationPublicKey: encodeBase64(keys.ed25519PublicKey, 'base64'),
      installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64url') } } });
    const payload = Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url');
    const isCurrent = createHostApprovalOriginCurrentness({
      credentials: { token: `e30.${payload}.sig`, encryption: { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(7), publicKey: new Uint8Array(32).fill(8) } },
      serverId: 'home-profile', serverApiUrl: 'https://home.example',
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated',
        features: { capabilities: { serverIdentity: { serverIdentityId: 'srv_home' } } } }) as never,
    });
    const { agentStartWorkDepth: _signed, ...withoutDepth } = origin;
    for (const [stored, current] of [
      [origin, true], [{ ...origin, agentStartWorkDepth: 0 }, false], [withoutDepth, false],
    ] as const) {
      const request = ApprovalRequestV2Schema.parse({
        v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2,
        createdBy: { surface: 'session_agent', sessionId: caller.sessionId }, requestedSurface: 'agent',
        actionId, actionArgs, summary: 'Start a Session', decision: { kind: 'approve', decidedAtMs: 2 },
        approval: { flow: 'deferred', result: 'optional' }, executionOriginV1: stored,
        preview: { requesterCredentialDisclosure: { v: 1, accountId: 'account-1', machineId: 'controller', disposition: 'ordinary_requester' } },
      });
      const stale: string[] = [];
      expect.soft(await isCurrent({ request, origin: stored, reportStale: reason => { stale.push(reason); } }),
        `depth ${JSON.stringify('agentStartWorkDepth' in stored ? stored.agentStartWorkDepth : 'removed')}`).toBe(current);
      expect.soft(stale).toEqual(current ? [] : ['credential_changed']);
    }
  });
});
