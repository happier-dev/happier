import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { QualifiedConnectedAccountGroupV4Schema, QualifiedConnectedAccountListResponseV4Schema } from '@happier-dev/protocol';
import { parseConnectedAccountRequestAuthCapabilityDocument } from '@happier-dev/agents/request-auth';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { createConnectedAccountRequestAuthService } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthService';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { createForegroundAdmissionError } from '@/cli/foregroundAdmissionFailure';
import { admitDaemonForegroundAgentRuntime } from '@/daemon/controlClient';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';
import { z } from 'zod/mini';
import { configuration } from '@/configuration';
import type { TrackedSession } from '@/daemon/types';
import { createForegroundAgentRuntimeAdmissionOwner as createForegroundAdmission,
  type ForegroundRetainedRunner, type PreparedForegroundAgentRuntimeAdmission } from './foregroundAdmission';
import { withRealForegroundAdmissionFixture } from './foregroundAdmission.testkit';
import { createCodexForegroundConnectedAccountFixture } from './prepareForegroundAdmission.codexConnectedServices.testkit';
import { promoteForegroundDaemonServiceAuthority as promoteForegroundAuthority } from './promoteForegroundDaemonServiceAuthority';
import { readAgentRuntimeDaemonServiceAuthorityForVerifiedMarker as readForegroundAuthority } from './sessionBridgeAuthorization';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { createBuiltInQualifiedNativeRefreshHarness as createQualifiedNativeRefreshHarness } from '../connectedServices/refresh/ConnectedServiceRefreshCoordinator.qualifiedRefresh.testkit';
import { createSessionConnectedServiceRuntimeAuthRefreshHandler } from '../connectedServices/sessionRuntimeAuthRefresh';
import { resolveConnectedServiceAuthForSpawn } from '../connectedServices/resolveConnectedServiceAuthForSpawn';
import { resolveConnectedServiceAuthForLaunch } from '../connectedServices/resolveConnectedServiceAuthForLaunch';
import { writeSessionMarker } from '../sessionRegistry';

import { HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { spawnTestProcess, waitForProcessExit } from '@/testkit/process/spawn';
import { stubUndiciFetch } from '@/testkit/http/stubUndiciFetch';
import {
  FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH,
  foregroundJoinConnectedState,
  ForegroundJoinConnectedStateSchema,
  ForegroundAgentRuntimeAdmissionRequestV1Schema,
  ForegroundAgentRuntimeAdmissionResponseV1Schema,
  HAPPIER_FOREGROUND_AGENT_RUNTIME_ADMISSION_FILE_ENV_KEY,
} from './foregroundAdmissionContract';
import { claimDaemonForegroundAgentRuntimeEnvironment } from '@/agent/runtime/session/process/foregroundAgentRuntimeAdmissionClient';
import { writeDaemonState } from '@/persistence';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

const transcript = vi.hoisted(() => ({ values: new Map<string, string[]>() }));
vi.mock('@/session/transport/rpc/localSessionRpcChannel', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/localSessionRpcChannel')>(),
  // The program that writes a Session's transcript is another process; this one takes every value.
  registerLocalSessionTranscriptSecrets: async ({ sessionId, values }: Readonly<{ sessionId: string; values: readonly string[] }>) => {
    transcript.values.set(sessionId, [...transcript.values.get(sessionId) ?? [], ...values]);
  },
}));

const claimInput = {
  canonicalSessionId: 'canonical-session-codex', httpPort: 40123,
  foregroundSatisfiedProfileSecretRequirementNames: [],
} as const;

describe('foreground Codex Connected Account lifecycle through real materialization', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    { agentId: 'codex', serviceId: 'openai-codex', home: 'CODEX_HOME', file: 'auth.json' },
    { agentId: 'claude', serviceId: 'claude-subscription', home: 'CLAUDE_CONFIG_DIR', file: '.credentials.json' },
  ] as const)('claims a terminal launch with a Broker sign-in for $agentId', async ({ agentId, serviceId, home, file }) => {
    let account!: Awaited<ReturnType<typeof createQualifiedNativeRefreshHarness>>;
    try {
      await withRealForegroundAdmissionFixture({
        async createRuntime({ home, controller }) {
          account = await createQualifiedNativeRefreshHarness({ happyHomeDir: home, controller, serviceId,
            openBrokerCredential: async ({ delivery }) => {
              expect(delivery).toBeUndefined();
              return { v: 1, values: { accessToken: 'broker-foreground-access', providerAccountId: 'foreground-account',
                expiresAtMs: '1940000000000' } };
            } });
          const read = account.readCredential.getMockImplementation()!;
          account.readCredential.mockImplementation(async request => {
            const row = await read(request);
            return { ...row, content: { t: 'plain', v: { pointer: 'broker' } },
              metadata: { ...row.metadata, secretLocation: 'broker' } };
          });
          return account.admittedRuntime;
        },
      }, async fixture => {
        const registry = createConnectedAccountRequestAuthSubjectRegistry();
        const admitted = await fixture.prepare({ agentId,
          backendTarget: { kind: 'backend', backendId: agentId, sourceKind: 'built_in' },
          connectedServices: { v: 2, bindingsByServiceId: {
            ...(agentId === 'claude' ? { 'happier.agent.claude/anthropic': { source: 'native' as const } } : {}),
            [`happier.agent.${agentId}/${serviceId}`]: { source: 'connected', selection: 'profile', profileId: 'work' },
          } },
        }, {
          connectedAccountsOwner: account.purposeRuntime.owner,
          connectedAccountRequestAuthRegistry: registry,
          resolveConnectedAccountRequestAuthHttpPort: () => claimInput.httpPort,
          activateSessionPurposeBindings: account.purposeRuntime.activateSessionPurposeBindings,
          activatePurposeBindings: account.purposeRuntime.activatePurposeBindings,
          connectedServicesMaterializationBaseDir: join(fixture.home, 'materialized'),
          resolveConnectedServiceAuthForSpawn: input => resolveConnectedServiceAuthForSpawn({
            ...input, credentials: account.credentials, api: account.api, qualifiedConnectedAccountApi: account.qualifiedApi,
            activeServerDir: join(fixture.home, 'active'), baseDir: join(fixture.home, 'materialized'),
          }),
          resolveDaemonSpawnHooks: async agentId => {
            const entry = await fixture.runtime.registry.acquireAgentCatalogEntry?.(agentId);
            return await entry?.getDaemonSpawnHooks?.() ?? null;
          },
        });
        expect(admitted, admitted.ok ? undefined : JSON.stringify(admitted.error)).toMatchObject({ ok: true });
        if (!admitted.ok) throw new Error(admitted.error.code);
        try {
          const claimed = await admitted.prepared.claim(claimInput);
          expect(claimed, claimed.ok ? undefined : JSON.stringify(claimed.error)).toMatchObject({ ok: true });
          if (!claimed.ok) throw new Error(claimed.error.code);
          if (agentId === 'codex') {
            expect(await readFile(join(claimed.environment[home]!, file), 'utf8')).toContain('broker-foreground-access');
          } else {
            const capabilityPath = claimed.environment.HAPPIER_CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH;
            expect(capabilityPath).toBeDefined();
            const capability = parseConnectedAccountRequestAuthCapabilityDocument(JSON.parse(await readFile(capabilityPath!, 'utf8')));
            const subject = capability && registry.authenticate(capability.capability);
            if (!subject) throw new Error('Foreground request auth was not published');
            const [use] = subject.listPurposeUses();
            if (!use) throw new Error('Claude request auth has no selected purpose');
            const broker = createConnectedAccountRequestAuthService({
              resolveCurrentBinding: ({ subject, binding }) => account.purposeRuntime.owner.resolveCurrentRequestAuthBinding({
                subjectId: subject.subjectId, binding, signal: new AbortController().signal,
              }),
              materializeHeaders: ({ subject, binding, resolved, materialization }) => account.purposeRuntime.owner.materializeRequestAuthBearer({
                subjectId: subject.subjectId, binding, resolved, materialization, signal: new AbortController().signal,
              }),
              refreshAfterAuthFailure: async () => { throw new Error('No external auth failure occurred'); },
              reportQuotaFailure: async () => { throw new Error('No external quota failure occurred'); },
            });
            await expect(broker.lookupRequestAuth({ subject, purpose: use.binding.purpose })).resolves.toMatchObject({
              headers: { authorization: 'Bearer broker-foreground-access' },
            });
          }
        } finally {
          await admitted.prepared.cleanup();
        }
      });
    } finally {
      await account?.dispose();
    }
  });

  it.each(['activation', 'claim'] as const)('records the prepared Pool member when the Pool moves before %s', async (phase) => {
    let account!: Awaited<ReturnType<typeof createQualifiedNativeRefreshHarness>>;
    try {
      await withRealForegroundAdmissionFixture({
        async createRuntime({ home, controller }) {
          account = await createQualifiedNativeRefreshHarness({ happyHomeDir: home, controller, groupBinding: true });
          return account.admittedRuntime;
        },
      }, async (fixture) => {
        const admitted = await fixture.prepare({ connectedServices: { v: 2, bindingsByServiceId: {
          'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'pool' },
        } } }, {
          activateSessionPurposeBindings: account.purposeRuntime.activateSessionPurposeBindings,
          activatePurposeBindings: (input) => {
            if (phase === 'activation') account.switchGroupAccount('backup');
            return account.purposeRuntime.activatePurposeBindings(input);
          },
          connectedServicesMaterializationBaseDir: join(fixture.home, 'materialized'),
          resolveConnectedServiceAuthForSpawn: (input) => resolveConnectedServiceAuthForSpawn({
            ...input, credentials: account.credentials, api: account.api, qualifiedConnectedAccountApi: account.qualifiedApi,
            credentialRefreshService: account.coordinator,
            activeServerDir: join(fixture.home, 'active'), baseDir: join(fixture.home, 'materialized'),
          }),
          resolveDaemonSpawnHooks: async (agentId) => {
            const entry = await fixture.runtime.registry.acquireAgentCatalogEntry?.(agentId);
            return await entry?.getDaemonSpawnHooks?.() ?? null;
          },
        });
        if (!admitted.ok) throw new Error(admitted.error.code);
        try {
          if (phase === 'claim') account.switchGroupAccount('backup');
          const claimed = await admitted.prepared.claim(claimInput);
          if (!claimed.ok) throw new Error(claimed.error.code);
          const nativeHome = claimed.environment.CODEX_HOME;
          if (!nativeHome) throw new Error('Foreground Codex home is unavailable');
          const nativeAccountId = JSON.parse(await readFile(join(nativeHome, 'auth.json'), 'utf8')).account_id;
          expect(nativeAccountId).toBe('work');
          expect(claimed.sessionConnectedAccounts).toMatchObject([{ purpose: 'primary', account: account.account }]);
        } finally {
          await admitted.prepared.cleanup();
        }
      });
    } finally {
      await account?.dispose();
    }
  });

  it.each([false, true])('refreshes the selected OAuth home and retires only that Session (held service: %s)', async held => {
    let retained: import('./foregroundAdmission').ForegroundRetainedRunner | undefined;
    const registry = new ConnectedServiceRuntimeRegistry();
    let account!: Awaited<ReturnType<typeof createQualifiedNativeRefreshHarness>>;
    await withRealForegroundAdmissionFixture({
      async createRuntime({ home, controller }) {
        account = await createQualifiedNativeRefreshHarness({ happyHomeDir: home, controller, runtimeRegistry: registry });
        return account.admittedRuntime;
      },
    }, async (fixture) => {
      const trackedSessions = new Map<SessionTrackingKey, TrackedSession>();
      const preparedBySession = new Map<string, PreparedForegroundAgentRuntimeAdmission>();
      const authorityBySession = new Map<string, NonNullable<Awaited<ReturnType<typeof readForegroundAuthority>>>>();
      let connectedServicePreparationError: unknown;
      const connectedServices = { v: 2 as const, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' },
      } };
      const admission = createForegroundAdmission({
        ...(held ? { onRetained(runner) { retained = runner; } } : { connectedServiceRuntimeRegistry: registry }),
        prepare: async (request) => {
          const result = await fixture.prepare({ connectedServices, sessionId: request.sessionId,
            attemptId: request.attemptId, foregroundPid: request.foregroundPid }, {
          activateSessionPurposeBindings: account.purposeRuntime.activateSessionPurposeBindings,
          activatePurposeBindings: account.purposeRuntime.activatePurposeBindings,
          connectedServicesMaterializationBaseDir: join(account.happyHomeDir, 'materialized'),
          resolveConnectedServiceAuthForSpawn: async (input) => {
            try { return await resolveConnectedServiceAuthForSpawn({
            ...input, credentials: account.credentials, api: account.api,
            qualifiedConnectedAccountApi: account.qualifiedApi,
            credentialRefreshService: account.coordinator,
            activeServerDir: join(account.happyHomeDir, 'active'), baseDir: join(account.happyHomeDir, 'materialized'),
            }); } catch (error) { connectedServicePreparationError = error; throw error; }
          },
          resolveDaemonSpawnHooks: async (agentId) => {
            const entry = await fixture.runtime.registry.acquireAgentCatalogEntry?.(agentId);
            return await entry?.getDaemonSpawnHooks?.() ?? null;
          },
          });
          if (result.ok) preparedBySession.set(request.sessionId, result.prepared);
          return result;
        },
        getHttpPort: () => 40123,
        async promoteDaemonServiceAuthority(input) {
          const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(input.foregroundPid), pid: input.foregroundPid, startedBy: 'terminal',
            happySessionId: input.canonicalSessionId, processStartTimeMs: input.runner.processStartTimeMs,
            processCommandHash: input.runner.processCommandHash };
          trackedSessions.set(tracked.trackingKey, tracked);
          const markerTime = Date.now();
          await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: input.foregroundPid, startedBy: 'terminal',
            happySessionId: input.canonicalSessionId,
            createdAt: markerTime, updatedAt: markerTime, processStartTimeMs: input.runner.processStartTimeMs,
            processCommandHash: input.runner.processCommandHash });
          const scope = { trackedSessions, happyHomeDir: fixture.home, publicReleaseRing: configuration.publicReleaseRing };
          const promoted = held
            ? await promoteForegroundAuthority({
                ...scope, joinedHttpPort: claimInput.httpPort, connectedServiceRuntimeRegistry: registry,
                canonicalSessionId: input.canonicalSessionId, foregroundPid: input.foregroundPid,
                authorityFilePath: input.authorityFilePath, capabilityDigest: input.capabilityDigest,
                invocationContext: input.invocationContext, spawnOptions: input.spawnOptions,
                ...ForegroundJoinConnectedStateSchema.parse(JSON.parse(JSON.stringify(foregroundJoinConnectedState(input)))),
              })
            : await promoteForegroundAuthority({ ...input, ...scope });
          if (promoted) {
            const authority = await readForegroundAuthority({ happyHomeDir: fixture.home,
              publicReleaseRing: configuration.publicReleaseRing, path: input.authorityFilePath,
              sessionId: input.canonicalSessionId, runner: input.runner });
            if (!authority) throw new Error('Promoted foreground authority failed real verification');
            authorityBySession.set(input.canonicalSessionId, authority);
          }
          return promoted;
        },
      });
      let secondForeground: ReturnType<typeof spawnTestProcess> | null = null;
      try {
        const claim = async (sessionId: string, foregroundPid: number, attemptId: string, provisionalSessionId = sessionId) => {
          const admitted = await admission.admit(fixture.request({ connectedServices, sessionId: provisionalSessionId, foregroundPid, attemptId }));
          expect(admitted.ok, admitted.ok ? undefined : `${admitted.error.code}; ${String(connectedServicePreparationError)}`).toBe(true);
          if (!admitted.ok) throw new Error(admitted.error.code);
          const descriptor = admitted.capability.descriptor;
          const capability = z.looseObject({ capability: z.string() }).parse(
            JSON.parse(await readFile(admitted.capability.admissionFilePath, 'utf8')),
          ).capability;
          const claimed = await admission.claimEnvironment({ v: 1, attemptId,
            provisionalSessionId, canonicalSessionId: sessionId,
            foregroundPid, pluginId: descriptor.pluginId, agentId: descriptor.agentId,
            occurrenceId: descriptor.occurrenceId, sourceCustody: descriptor.sourceCustody, capability,
            ...(typeof admitted.launchPolicy.nativeHomeSourceEnvironmentKey === 'string'
              ? { nativeHomeSourceEnvironmentValue: process.env[admitted.launchPolicy.nativeHomeSourceEnvironmentKey] ?? null }
              : {}),
            foregroundSatisfiedProfileSecretRequirementNames: [] });
          expect(claimed.ok, claimed.ok ? undefined : claimed.error.code).toBe(true);
          if (!claimed.ok) throw new Error(claimed.error.code);
          if (held) {
            expect(registry.getBySessionId(sessionId)).toBeNull();
            if (!retained) throw new Error('Foreground claim did not retain the runner');
            await retained.publish(claimInput.httpPort);
            retained = undefined;
          }
          // Real materialization and the foreground claim must carry the same
          // admitted Account into native open, not only credential-bearing env.
          writeDaemonState({ pid: foregroundPid, httpPort: 40123, controlToken: 'synthetic-control',
            startedAt: Date.now(), startedWithCliVersion: 'fixture' });
          // Only the daemon HTTP response is replaced: the real private handoff,
          // control client and foreground startup reader consume the owner result.
          const actualTransport = await vi.importActual<typeof import('undici')>('undici');
          const transport = stubUndiciFetch(async () => new Response(JSON.stringify(claimed), { status: 200 }));
          try {
            expect(await claimDaemonForegroundAgentRuntimeEnvironment({
              env: { [HAPPIER_FOREGROUND_AGENT_RUNTIME_ADMISSION_FILE_ENV_KEY]: admitted.capability.admissionFilePath },
              provisionalSessionId, canonicalSessionId: sessionId, attemptId, foregroundPid,
              foregroundSatisfiedProfileSecretRequirementNames: [],
              ...(typeof admitted.launchPolicy.nativeHomeSourceEnvironmentKey === 'string'
                ? { nativeHomeSourceEnvironmentValue: process.env[admitted.launchPolicy.nativeHomeSourceEnvironmentKey] ?? null }
                : {}),
            })).toMatchObject({ sessionConnectedAccounts: [{ purpose: 'primary', account: account.account }] });
          } finally {
            transport.mockImplementation(actualTransport.fetch);
          }
          return claimed;
        };
        const provisionalSessionId = 'provisional-session-codex';
        const claimed = await claim(claimInput.canonicalSessionId, fixture.foregroundPid, 'attempt-1', provisionalSessionId);
        expect(registry.getBySessionId(claimInput.canonicalSessionId)).toMatchObject({
          pid: fixture.foregroundPid, agentId: 'codex',
          materializationKey: provisionalSessionId,
          ...(!held ? { exactPurposeBindingSubjectId: `agent-session:${claimInput.canonicalSessionId}` } : {}),
        });
        secondForeground = spawnTestProcess(process.execPath, fixture.foregroundProcessArgs);
        await once(secondForeground, 'spawn');
        if (!secondForeground.pid) throw new Error('Second real foreground process unavailable');
        const secondSessionId = 'canonical-session-codex-other';
        const secondClaim = await claim(secondSessionId, secondForeground.pid, 'attempt-2');
        const secondNativeHome = secondClaim.environment.CODEX_HOME;
        if (!secondNativeHome) throw new Error('Second promoted native home unavailable');
        const nativeHome = claimed.environment.CODEX_HOME;
        if (!nativeHome) throw new Error('Promoted native home unavailable');
        expect(secondNativeHome).toBe(nativeHome);
        const tracked = trackedSessions.get(legacyPidSessionTrackingKey(fixture.foregroundPid));
        expect(tracked?.agentRuntimeDaemonServiceAuthorityFilePath).toBeTruthy();
        const purpose = { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' };
        const exactPurpose = { purpose, serviceRefs: [account.service],
          exactPurposeBindingSubjectId: `agent-session:${claimInput.canonicalSessionId}`,
          sessionId: claimInput.canonicalSessionId, signal: new AbortController().signal };
        await expect(account.purposeRuntime.owner.getBinding(exactPurpose)).resolves.toMatchObject({ account: account.account });
        const secondExactPurpose = { ...exactPurpose, sessionId: secondSessionId,
          exactPurposeBindingSubjectId: `agent-session:${secondSessionId}` };
        await expect(account.purposeRuntime.owner.getBinding(secondExactPurpose)).resolves.toMatchObject({ account: account.account });
        await expect(stat(secondNativeHome)).resolves.toBeTruthy();
        await expect(stat(nativeHome)).resolves.toBeTruthy();
        stubUndiciFetch(async () => new Response(JSON.stringify({
          access_token: 'access-fresh', refresh_token: 'refresh-fresh', id_token: 'id-fresh', expires_in: 3600,
        }), { status: 200 }));
        const authority = authorityBySession.get(claimInput.canonicalSessionId);
        const prepared = preparedBySession.get(provisionalSessionId);
        if (!authority || !prepared) throw new Error('Actual promoted native auth source is unavailable');
        const refresh = createSessionConnectedServiceRuntimeAuthRefreshHandler({ registry,
          captureSessionAuthority: () => ({ identity: authority, isCurrent: () => prepared.isCurrent()
            && fixture.runtime.controller.isRuntimeRegistryCurrent(fixture.runtime.registry)
            && trackedSessions.get(legacyPidSessionTrackingKey(fixture.foregroundPid)) === tracked }),
          resolveDaemonAuthBridge: async (serviceId) => ({ serviceId, async refresh(request, context) {
            if (!context || !request.expectedCredentialRevision || !request.refreshAttemptId) {
              return { status: 'unavailable', reason: 'missing_authority' };
            }
            return await account.coordinator.refreshConnectedServiceCredentialForRuntimeAuthBridge({
              target: context.target, authority: context.authority, isCurrent: context.isCurrent,
              acceptSettledCredentialRevision: context.acceptSettledCredentialRevision,
              serviceId, profileId: 'work', expectedCredentialRevision: request.expectedCredentialRevision,
              refreshAttemptId: request.refreshAttemptId,
            });
          } }),
        });
        await expect(refresh({ sessionId: claimInput.canonicalSessionId,
          selection: { kind: 'profile', serviceId: 'happier.agent.codex/openai-codex', profileId: 'work' },
          expectedCredentialRevision: account.firstRevision, refreshAttemptId: 'native-own-refresh',
        })).resolves.toMatchObject({ ok: true, result: { status: 'refreshed', result: { credentialRevision: account.secondRevision } } });
        for (const sessionId of [claimInput.canonicalSessionId, secondSessionId]) {
          expect(transcript.values.get(sessionId)).toContain('access-fresh');
        }
        // Real resolution/materialization must reread the rotated credential while
        // preserving the already-promoted launch's exact subject and resources.
        let materializedRevision: string | null = null;
        const fresh = await account.purposeRuntime.owner.materialize({ ...exactPurpose,
          expectedAccount: account.account,
          credentialRevisionBasis: { expectedCredentialRevision: account.secondRevision,
            captureCredentialRevision: revision => { materializedRevision = revision; } },
          request: { kind: 'files', fileIds: ['auth.json'] } });
        expect(materializedRevision).toBe(account.secondRevision);
        expect(fresh.kind).toBe('files');
        if (fresh.kind !== 'files') throw new Error('Fresh native auth is not files');
        expect(JSON.parse(new TextDecoder().decode(fresh.files['auth.json']))).toMatchObject({
          access_token: 'access-fresh', refresh_token: '', tokens: { access_token: 'access-fresh', refresh_token: '' },
        });
        await expect(stat(nativeHome)).resolves.toBeTruthy();
        expect(tracked?.agentRuntimeDaemonServiceAuthorityFilePath).toBeTruthy();
        // Distribution rematerializes both registered Sessions, rather than
        // invalidating unrelated exact purpose leases through a global callback.
        expect(registry.getBySessionId(secondSessionId)).toMatchObject({ pid: secondForeground.pid });
        await expect(account.purposeRuntime.owner.getBinding(secondExactPurpose)).resolves.toMatchObject({ account: account.account });
        expect(JSON.parse(await readFile(join(secondNativeHome, 'auth.json'), 'utf8'))).toMatchObject({ access_token: 'access-fresh' });
        await admission.releaseSession(secondSessionId);
        if (held) registry.unregisterPid(secondForeground.pid);
        expect(registry.getBySessionId(secondSessionId)).toBeNull();
        await expect(account.purposeRuntime.owner.getBinding(secondExactPurpose)).resolves.toBeNull();
        await expect(account.purposeRuntime.owner.materialize({ ...secondExactPurpose,
          request: { kind: 'files', fileIds: ['auth.json'] },
        })).rejects.toMatchObject({ code: 'plugin_host_access_resource_not_selected' });
        await expect(stat(secondNativeHome)).resolves.toBeTruthy();
        expect(registry.getBySessionId(claimInput.canonicalSessionId)).not.toBeNull();
        await expect(account.purposeRuntime.owner.getBinding(exactPurpose)).resolves.toMatchObject({ account: account.account });
        await admission.releaseSession(claimInput.canonicalSessionId);
        if (held) registry.unregisterPid(fixture.foregroundPid);
        expect(registry.getBySessionId(claimInput.canonicalSessionId)).toBeNull();
        await expect(account.purposeRuntime.owner.getBinding(exactPurpose)).resolves.toBeNull();
        await expect(account.purposeRuntime.owner.materialize({ ...exactPurpose,
          request: { kind: 'files', fileIds: ['auth.json'] },
        })).rejects.toMatchObject({ code: 'plugin_host_access_resource_not_selected' });
        await expect(stat(nativeHome)).resolves.toBeTruthy();
        expect(JSON.parse(await readFile(join(nativeHome, 'auth.json'), 'utf8'))).toMatchObject({ access_token: 'access-fresh' });
      } finally {
        try { await admission.dispose(); }
        finally {
          if (secondForeground?.pid) {
            secondForeground.kill();
            expect(await waitForProcessExit(secondForeground.pid)).toBe(true);
          }
        }
      }
    });
  });

  it('binds the native Account purpose to the exact claimed Session and retains its Account home after Session cleanup', async () => {
    const account = await createCodexForegroundConnectedAccountFixture();
    try {
      await withRealForegroundAdmissionFixture({ runtimeOptions: account.runtimeOptions }, async (fixture) => {
        const admitted = await fixture.prepare({ connectedServices: account.connectedServices }, await account.dependenciesFor(fixture.runtime.registry, fixture.directory));
        expect(admitted.ok, admitted.ok ? undefined : `${admitted.error.code}; materializations=${account.materializations.length}`).toBe(true);
        if (!admitted.ok) throw new Error(admitted.error.code);
        const materialized = account.materializations[0];
        if (!materialized) throw new Error('Real Codex materialization was not prepared');
        const operationSubjectId = materialized.materializationPurposeLease?.subjectId;
        if (!operationSubjectId) throw new Error('Foreground materialization has no exact purpose authority');
        const operationBinding = {
          purpose: account.purpose, serviceRefs: [account.service],
          exactPurposeBindingSubjectId: operationSubjectId,
          signal: new AbortController().signal,
        };
        await expect(account.owner.getBinding(operationBinding)).resolves.toMatchObject({
          account: { service: account.service, accountId: 'work' },
        });
        const nativeHome = materialized.env[HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY];
        if (!nativeHome) throw new Error('Codex materializer did not publish native-home custody');
        const nativeAuth = await readFile(join(nativeHome, 'auth.json'), 'utf8');
        // Native Codex receives the selected Account's access proof, while the
        // Connected Account owner retains refresh/rotation authority.
        expect(JSON.parse(nativeAuth)).toMatchObject({
          auth_mode: 'chatgptAuthTokens', OPENAI_API_KEY: null,
          access_token: 'work-access', refresh_token: '', id_token: 'work-id', account_id: 'work-account',
          tokens: { access_token: 'work-access', refresh_token: '', id_token: 'work-id', account_id: 'work-account' },
        });
        expect(nativeAuth).not.toContain('work-refresh');
        const exactSessionBinding = {
          purpose: account.purpose, serviceRefs: [account.service],
          exactPurposeBindingSubjectId: `agent-session:${claimInput.canonicalSessionId}`,
          sessionId: claimInput.canonicalSessionId, signal: new AbortController().signal,
        };
        await expect(account.owner.getBinding(exactSessionBinding)).resolves.toBeNull();
        const claimed = await admitted.prepared.claim(claimInput);
        expect(claimed.ok, claimed.ok ? undefined : `native Account claim: ${claimed.error.code}`).toBe(true);
        if (!claimed.ok) throw new Error(claimed.error.code);
        expect(claimed.environment.CODEX_HOME).toBe(nativeHome);
        await expect(readFile(join(nativeHome, 'auth.json'), 'utf8')).resolves.toBe(nativeAuth);
        await expect(account.owner.getBinding(exactSessionBinding)).resolves.toMatchObject({
          purpose: 'primary', service: account.service,
          account: { service: account.service, accountId: 'work' },
        });
        // The real Codex launch consumes native auth.json, not an HTTP bearer
        // capability. External Agent keepers exercise that distinct transport.
        expect(claimed.environment).not.toHaveProperty('HAPPIER_CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH');
        expect(materialized.requestAuthPurposeBindings).toEqual([]);
        await admitted.prepared.cleanup();
        await expect(account.owner.getBinding(operationBinding)).resolves.toBeNull();
        await expect(account.owner.getBinding(exactSessionBinding)).resolves.toBeNull();
        await expect(account.owner.materialize({ ...exactSessionBinding,
          request: { kind: 'files', fileIds: ['auth.json'] },
        })).rejects.toMatchObject({ code: 'plugin_host_access_resource_not_selected' });
        await expect(readFile(join(nativeHome, 'auth.json'), 'utf8')).resolves.toBe(nativeAuth);
      });
    } finally {
      await account.cleanup();
    }
  });

  it('preserves the daemon group-authority refusal for a retained Codex Session before opening credentials', async () => {
    const memberIds = ['primary', 'backup'];
    const account = await createCodexForegroundConnectedAccountFixture(memberIds);
    const group = QualifiedConnectedAccountGroupV4Schema.parse({
      v: 1, ref: { service: account.service, groupId: 'codex-main' }, incarnation: 'retained-codex-pool',
      displayName: 'Codex main', policy: { strategy: 'priority', autoSwitch: true },
      activeConnectedAccountId: 'primary', generation: 5, runtimeStateRevision: 0, state: {},
      createdAt: 1, updatedAt: 2,
      members: memberIds.map((connectedAccountId, priority) => ({
        v: 1, connectedAccountId, priority, enabled: true, state: {}, createdAt: 1, updatedAt: 2,
      })),
    });
    const accounts = QualifiedConnectedAccountListResponseV4Schema.parse({
      service: account.service,
      accounts: memberIds.map(accountId => ({
        ref: { service: account.service, accountId }, status: accountId === 'primary' ? 'needs_reauth' : 'connected',
        authenticationModeId: 'oauth', revisionSemantics: 'revisioned', credentialRevision: account.revision,
        configurationReady: true, configurationRevision: 'configuration-1', scopes: [],
      })),
    });
    const rawGroupMutationPath = '/v4/connect/qualified/group/active-account';
    const originalPost = axios.post.bind(axios);
    const rawMutations: string[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (...args) => {
      if (new URL(String(args[0])).pathname === rawGroupMutationPath) {
        rawMutations.push(rawGroupMutationPath);
        throw new Error('Foreground admission must use the daemon group owner');
      }
      return await originalPost(...args);
    });
    try {
      await withRealForegroundAdmissionFixture({ runtimeOptions: account.runtimeOptions }, async fixture => {
        const { machineId, ...request } = fixture.request({
          existingSessionId: 'retained-codex-session',
          vendorResumeId: 'retained-native-session',
          connectedServices: { v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'codex-main' },
          } },
        });
        const dependencies = await account.dependenciesFor(fixture.runtime.registry, fixture.directory);
        // The daemon cannot supply an advertised switch coordinator. Its launch
        // wrapper and the group decision still run with exact Home projections.
        const createCoordinator = vi.fn(async () => null);
        const admission = createForegroundAdmission({
          getHttpPort: () => claimInput.httpPort,
          prepare: incoming => fixture.prepare(incoming, {
            ...dependencies,
            resolveConnectedServiceAuthForSpawn: input => resolveConnectedServiceAuthForLaunch({
              ...input, credentials: account.credentials, api: account.api, activeServerDir: configuration.activeServerDir,
              baseDir: join(fixture.directory, 'materialized'),
              qualifiedConnectedAccountApi: { readGroup: async () => group, listAccounts: async () => accounts },
            }, createCoordinator),
          }),
        });
        try {
          writeDaemonState({ pid: fixture.foregroundPid, httpPort: claimInput.httpPort, controlToken: 'synthetic-control',
            startedAt: Date.now(), startedWithCliVersion: 'fixture' });
          const actualTransport = await vi.importActual<typeof import('undici')>('undici');
          const transport = stubUndiciFetch(async (url: string, init?: RequestInit) => {
            expect(new URL(String(url)).pathname).toBe(FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH);
            const incoming = ForegroundAgentRuntimeAdmissionRequestV1Schema.parse(JSON.parse(String(init?.body)));
            const result = await admission.admit({ ...incoming, machineId });
            return new Response(JSON.stringify(ForegroundAgentRuntimeAdmissionResponseV1Schema.parse(result)), { status: 200 });
          });
          try {
            const refused = await admitDaemonForegroundAgentRuntime(request);
            expect(createCoordinator).toHaveBeenCalledOnce();
            expect(rawMutations).toEqual([]);
            expect(account.requestPaths).not.toContain('/v4/connect/qualified/credential');
            expect(refused).toMatchObject({
              ok: false, error: {
                kind: 'launch_error', code: 'connected_service_auth_group_authority_resolution_unavailable',
              },
            });
            if (refused.ok) throw new Error('Foreground admission unexpectedly succeeded');
            expect(createForegroundAdmissionError(refused.error)).toMatchObject({
              code: 'connected_service_auth_group_authority_resolution_unavailable',
            });
          } finally {
            transport.mockImplementation(actualTransport.fetch);
          }
        } finally {
          await admission.dispose();
        }
      });
    } finally {
      await account.cleanup();
    }
  });

  it('refuses direct Team material before opening credentials when Session birth fails', async () => {
    const account = await createCodexForegroundConnectedAccountFixture();
    try {
      await withRealForegroundAdmissionFixture({ runtimeOptions: account.runtimeOptions }, async fixture => {
        const error = { kind: 'launch_error', code: 'session_creation_failed', message: 'Home refused creation' } as const;
        const result = await fixture.prepare({ sessionBirth: {}, connectedServices: { v: 2, bindingsByServiceId: {
          'happier.agent.codex/openai-codex': { source: 'team_resource', resourceId: 'team-share', deliveryMode: 'direct',
            disclosedMember: { service: account.service, accountId: 'work' } },
        } } }, {
          ...await account.dependenciesFor(fixture.runtime.registry, fixture.directory),
          commitSessionBirth: async () => ({ ok: false, error }),
        });
        expect(result).toMatchObject({ ok: false, error });
        expect(account.requestPaths).not.toContain('/v4/connect/qualified/credential');
        expect(account.materializations).toHaveLength(0);
      });
    } finally {
      await account.cleanup();
    }
  });

  it.each(['attach', 'exit', 'publication refusal', 'promotion refusal', 'claim failure'] as const)(
    'keeps one foreground claim and pending birth through %s', async outcome => {
      const account = await createCodexForegroundConnectedAccountFixture();
      try {
        await withRealForegroundAdmissionFixture({ runtimeOptions: account.runtimeOptions }, async fixture => {
          const dependencies = await account.dependenciesFor(fixture.runtime.registry, fixture.directory);
          const sessionCreationTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'account', creationKey: 'foreground' });
          const sessionCreation = { sessionId: claimInput.canonicalSessionId, attachFilePath: join(fixture.home, 'attach') };
          const request = fixture.request({ connectedServices: account.connectedServices, sessionBirth: { sessionCreationTag } });
          const retained: ForegroundRetainedRunner[] = [];
          const counts = { activation: 0, claim: 0, cleanup: 0, birth: 0, promotion: 0 };
          const owner = createForegroundAdmission({
            prepare: async (input, signal) => {
              const result = await fixture.prepare(input, {
                ...dependencies, signal,
                activateSessionPurposeBindings: binding => {
                  counts.activation++;
                  return account.owner.activateSessionPurposeBindings(binding);
                },
              });
              if (!result.ok) return result;
              const { prepared } = result;
              return { ok: true, prepared: {
                ...prepared, sessionCreation, pendingBirth: { sessionCreationTag, commit: async () => {
                  counts.birth++;
                  return { kind: 'committed', sessionCreation };
                } },
                claim: async claim => { counts.claim++; return await prepared.claim(claim); },
                cleanup: async () => { counts.cleanup++; await prepared.cleanup(); },
              } };
            },
            onRetained: runner => {
              if (outcome === 'claim failure') throw new Error('Foreground invocation closed');
              retained.push(runner);
            },
            promoteDaemonServiceAuthority: async input => {
              counts.promotion++;
              const document = JSON.parse(await readFile(input.authorityFilePath, 'utf8'));
              expect(document.httpPort).toBe(43127);
              expect(document.sessionId).toBe(sessionCreation.sessionId);
              expect(document.runner).toEqual(input.runner);
              expect(document.retainedAgent).toEqual(input.retainedAgent);
              return outcome !== 'promotion refusal';
            },
          });
          try {
            const admitted = await owner.admit(request);
            if (!admitted.ok) throw new Error(admitted.error.code);
            const { descriptor, admissionFilePath, authorityFilePath } = admitted.capability;
            const capability = z.looseObject({ capability: z.string() }).parse(JSON.parse(await readFile(admissionFilePath, 'utf8'))).capability;
            const claim = () => owner.claimEnvironment({
              v: 1, attemptId: request.attemptId, provisionalSessionId: request.sessionId,
              canonicalSessionId: sessionCreation.sessionId, foregroundPid: fixture.foregroundPid, capability,
              pluginId: descriptor.pluginId, agentId: descriptor.agentId, occurrenceId: descriptor.occurrenceId,
              sourceCustody: descriptor.sourceCustody, foregroundSatisfiedProfileSecretRequirementNames: [],
              nativeHomeSourceEnvironmentValue: null,
            });
            if (outcome === 'claim failure') {
              await expect(claim()).rejects.toThrow('Foreground invocation closed');
              await vi.waitFor(() => expect(stat(admissionFilePath)).rejects.toMatchObject({ code: 'ENOENT' }));
            } else {
              const claimed = await claim();
              if (!claimed.ok) throw new Error(claimed.error.code);
              expect(claimed.environment.CODEX_HOME).toBe(account.materializations[0]?.env[HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY]);
              await expect(stat(authorityFilePath)).rejects.toMatchObject({ code: 'ENOENT' });
              expect(counts.promotion).toBe(0);
              expect(retained).toHaveLength(1);
              await expect(claim()).rejects.toThrow();
              await expect(owner.admit({ ...request, attemptId: 'second', sessionId: sessionCreation.sessionId })).rejects.toThrow();
              const runner = retained[0]!;
              if (outcome === 'exit') {
                await owner.releaseSession(sessionCreation.sessionId);
                await expect(runner.publish(43127)).rejects.toThrow();
              } else if (outcome === 'publication refusal') {
                await expect(runner.publish(0)).rejects.toThrow();
              } else if (outcome === 'promotion refusal') {
                await expect(runner.publish(43127)).rejects.toThrow();
              } else {
                await runner.publish(43127);
                await expect(runner.publish(43128)).rejects.toThrow();
                await expect(owner.commitPendingBirth({ attemptId: request.attemptId, capability }))
                  .resolves.toEqual({ kind: 'committed', sessionCreation });
              }
            }
            await owner.release(request.attemptId, request.sessionId);
            if (outcome === 'attach') await expect(stat(authorityFilePath)).resolves.toBeDefined();
            else await expect(stat(authorityFilePath)).rejects.toMatchObject({ code: 'ENOENT' });
            await expect(stat(admissionFilePath)).rejects.toMatchObject({ code: 'ENOENT' });
            expect(account.materializations).toHaveLength(1);
            expect(counts).toEqual({ activation: 1, claim: 1, cleanup: 1,
              birth: outcome === 'attach' ? 1 : 0, promotion: outcome === 'attach' || outcome === 'promotion refusal' ? 1 : 0 });
          } finally {
            await owner.dispose();
          }
        });
      } finally {
        await account.cleanup();
      }
    },
  );

  it('retires a failed foreground claim and its bootstrap files without deleting the Account home', async () => {
    const account = await createCodexForegroundConnectedAccountFixture();
    try {
      await withRealForegroundAdmissionFixture({ runtimeOptions: account.runtimeOptions }, async (fixture) => {
        const dependencies = await account.dependenciesFor(fixture.runtime.registry, fixture.directory);
        const admission = createForegroundAdmission({
          prepare: request => fixture.prepare({ connectedServices: account.connectedServices,
            sessionId: request.sessionId, attemptId: request.attemptId, foregroundPid: request.foregroundPid,
          }, dependencies),
          getHttpPort: () => claimInput.httpPort,
        });
        try {
          const request = fixture.request({ connectedServices: account.connectedServices });
          const admitted = await admission.admit(request);
          expect(admitted.ok, admitted.ok ? undefined : `${admitted.error.code}; materializations=${account.materializations.length}`).toBe(true);
          if (!admitted.ok) throw new Error(admitted.error.code);
          const nativeHome = account.materializations[0]?.env[HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY];
          if (!nativeHome) throw new Error('Prepared Codex native home is unavailable');
          await expect(stat(nativeHome)).resolves.toBeTruthy();
          await expect(stat(admitted.capability.admissionFilePath)).resolves.toBeTruthy();
          await expect(stat(admitted.capability.bootstrapFilePath)).resolves.toBeTruthy();
          const capability = z.looseObject({ capability: z.string() }).parse(
            JSON.parse(await readFile(admitted.capability.admissionFilePath, 'utf8')),
          ).capability;
          const descriptor = admitted.capability.descriptor;
          const claimRequest = { v: 1, attemptId: request.attemptId,
            provisionalSessionId: request.sessionId, canonicalSessionId: claimInput.canonicalSessionId,
            foregroundPid: request.foregroundPid, pluginId: descriptor.pluginId, agentId: descriptor.agentId,
            occurrenceId: descriptor.occurrenceId, sourceCustody: descriptor.sourceCustody, capability,
            ...(typeof admitted.launchPolicy.nativeHomeSourceEnvironmentKey === 'string'
              ? { nativeHomeSourceEnvironmentValue: process.env[admitted.launchPolicy.nativeHomeSourceEnvironmentKey] ?? null }
              : {}),
            foregroundSatisfiedProfileSecretRequirementNames: [],
          } satisfies Parameters<typeof admission.claimEnvironment>[0];
          const expectClaimRefused = async () => {
            const claimed = await admission.claimEnvironment(claimRequest).catch((error: unknown) => {
              // The existing liveness owner may have retired this exact attempt
              // already; accept only its specific unavailable refusal.
              if (error instanceof Error && error.message === 'Foreground Agent runtime admission is unavailable') return null;
              throw error;
            });
            if (claimed !== null) expect(claimed).toMatchObject({
              ok: false, error: { code: 'runner_entrypoint_unavailable' },
            });
          };
          process.kill(fixture.foregroundPid);
          expect(await waitForProcessExit(fixture.foregroundPid)).toBe(true);
          await expectClaimRefused();
          // The answer goes first; the release follows it.
          await vi.waitFor(() => expect(stat(admitted.capability.admissionFilePath)).rejects.toMatchObject({ code: 'ENOENT' }));
          await vi.waitFor(() => expect(stat(admitted.capability.bootstrapFilePath)).rejects.toMatchObject({ code: 'ENOENT' }));
          await expectClaimRefused();
          await expect(stat(nativeHome)).resolves.toBeTruthy();
        } finally {
          await admission.dispose();
        }
      });
    } finally {
      await account.cleanup();
    }
  });

});
