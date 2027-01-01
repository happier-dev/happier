import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { HOSTED_ANALYTICS_CHANGED_EVENT_V1, HOSTED_ANALYTICS_WATCH_EVENT_V1,
  HostedAnalyticsWatchV1Schema } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { PluginError } from '@happier-dev/plugin-sdk';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { projectRequesterAccountActionAuthorization, readRequesterDeploymentArtifactStore } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createArtifactOwnerRecipientFixture } from '@/api/artifacts/accountArtifactStore.testkit';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import {
  registerAccountHomeHttp,
  registerAccountArtifactRoutes,
} from '@/session/actions/widgetApproval.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createDaemonExternalActionContributedInvoker } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createProductionPluginInvocationServiceOwners } from './production';

const tokenFor = (accountId: string) =>
  `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;

describe("nested host Actions inside a requester agent Session's contributed Action", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reads the requester's Artifact with the requester's admitted custody on another Account's Machine, never the installed Account", async () => {
    // Live fa23: happier.analytics-views/read called artifact.get from a foreign
    // Account's agent Session and failed approval_context_unavailable.
    const home = 'https://requester-home.test';
    const machineId = 'shared-machine';
    const installationId = 'installation';
    const serverIdentityId = 'srv_requester-home';
    const requesterId = 'view-recipient';
    const target = { kind: 'machine' as const, machineId };
    const requester = { token: tokenFor(requesterId), encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(41) } };
    const installed = { token: tokenFor('daemon-owner'), encryption: null };
    const app = fastify();
    const features = registerAccountHomeHttp(app, {
      accountId: requesterId,
      serverId: serverIdentityId,
      encryptionMode: 'e2ee',
      sealRecipient: await createArtifactOwnerRecipientFixture({
        homeId: serverIdentityId, accountId: requesterId, accountSecret: requester.encryption.secret,
      }),
    });
    registerAccountArtifactRoutes(app, requesterId, { encryptionMode: 'e2ee' });
    const bearers: string[] = [];
    app.addHook('onRequest', async (request, reply) => {
      const bearer = request.headers.authorization;
      if (typeof bearer === 'string') bearers.push(bearer);
      // At Home only the requester may read its Artifacts.
      if (
        request.url.startsWith('/v1/artifacts') &&
        bearer !== `Bearer ${requester.token}`
      ) {
        return reply.code(404).send({ error: 'not_found' });
      }
    });
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: home });
    vi.stubGlobal('fetch', async () => Response.json(features));
    // Machine identity is persistent machine-local configuration, a system boundary.
    await updateMachineRegistration(() => ({ machineId }));
    const body = JSON.stringify({
      kind: 'analytics_view.v1',
      marker: 'REQUESTER_VIEW',
    });
    const keyPair = installationKeyPairFixture();
    const rootFor = (
      accountId: string,
    ): ExternalActionExecutionAuthorizationV1 => ({
      v: 1,
      token: `${accountId}-agent-root`,
      binding: {
        accountId,
        authentication: { kind: 'account', tokenEpoch: 1 },
        custodianAccountId: 'daemon-owner',
        serverIdentityId,
        machineId,
        installationId,
        actionId: 'action.invoke',
        requestId: `${accountId}-agent-view`,
        requestEnvelopeDigest: 'd'.repeat(43),
        accountEncryptionMode: 'e2ee',
        target,
        sessionActionOrigin: {
          v: 1,
          caller: {
            kind: 'session',
            sessionId: 'viewer-agent-session',
            starterDepth: 0,
            turnDepth: 0,
          },
          sourceTurnId: 'viewer-turn',
          callerPermissionMode: 'default',
          causalPermissionAuthority: null,
          requestId: `${accountId}-agent-view`,
        },
        sessionActionSource: { machineId, installationId },
      },
    });
    // The daemon Session Account path projects the admitted root with the
    // requester Session's own bootstrap custody.
    const admitted = await projectRequesterAccountActionAuthorization({
      authorization: rootFor(requesterId),
      serverIdentityId,
      bootstrap: {
        credentials: requester,
        serverHttpBaseUrl: home,
        isCurrent: async () => true,
        getBoundSessionId: () => 'viewer-agent-session',
        attribution: {
          serverId: serverIdentityId,
          accountId: requesterId,
          machineId,
          installationId,
        },
      },
    });
    expect(admitted).not.toBeNull();
    // The requester's own E2EE View, sealed with the requester's Account material.
    const { artifactId } = await runWithServerHttpBaseUrl(home, () => readRequesterDeploymentArtifactStore(admitted!)!.create({
      header: { kind: 'analytics_view.v1' }, body,
      authorizationHeaders: async () => ({ Authorization: `Bearer ${requester.token}` }),
    }));
    // Production plugin services execute nested host Actions through the
    // INSTALLED daemon credentials (resolveExecutablePluginRuntimeRegistry).
    const actionExecutor = createCliActionExecutorFromCredentials({
      credentials: installed,
      readCredentials: async () => installed,
      serverId: serverIdentityId,
      serverApiUrl: home,
      machineId,
      serverIdentityId,
      externalActionMachineRequestPrivateKey: keyPair.secretKey,
      externalActionMachineInstallationId: installationId,
      pluginActionExecutionOwner: 'current_process',
      // The committed registry owns nested contributed targets, as in production.
      invokeContributedAction: request => createCommittedContributedActionInvoker({
        acquireRuntimeRegistryLease: async () => lease })(request),
    });
    const owners = createProductionPluginInvocationServiceOwners({
      actionExecutor,
      invokeContributedAction: async () => {
        throw new Error('No nested contributed Action expected');
      },
    });
    // The Analytics Views read handler: it opens the View with artifact.get,
    // then runs the View's saved source through another contributed Action.
    const settle = (failure: unknown) => {
      if (failure instanceof PluginError) return { pluginError: failure.code, details: failure.details };
      throw failure;
    };
    let invocationInput: unknown;
    let nested: Readonly<{ view?: unknown; source?: unknown }> = {};
    let observeView: (() => ReturnType<typeof createRequesterCurrentnessSocketHarness>) | undefined;
    let observeHostedSource = false;
    const runtime = createExternalActionRuntime('global', 'happier.analytics-views', async context => {
      if ((invocationInput as { source?: true } | undefined)?.source) return;
        if (observeView) {
            const channel = await observeView();
            const invalidate = vi.fn();
            try {
                if (observeHostedSource) {
                    const watched = Promise.withResolvers<{ watch: ReturnType<typeof HostedAnalyticsWatchV1Schema.parse>; token: unknown }>();
                    channel.server.on('connection', socket => {
                        socket.on(HOSTED_ANALYTICS_WATCH_EVENT_V1, (payload, ack) => {
                            const watch = HostedAnalyticsWatchV1Schema.parse(payload);
                            if (!watch.active) return;
                            ack({ ok: true });
                            watched.resolve({ watch, token: socket.handshake.auth.token });
                        });
                    });
                    const subscription = await context.services.actions.observe(DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1,
                        { serverId: serverIdentityId, environmentId: 'env-view' }, invalidate).catch(settle);
                    nested = { view: subscription && 'dispose' in subscription ? { observing: true } : subscription };
                    if (!subscription || !('dispose' in subscription)) {
                        expect(channel.clients).toHaveLength(0);
                        return;
                    }
                    try {
                        const { watch, token } = await watched.promise;
                        expect(token).toBe(requester.token);
                        expect(watch).toMatchObject({ serverId: serverIdentityId, environmentId: 'env-view' });
                        await vi.waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
                        for (const peer of channel.server.sockets.sockets.values()) {
                            peer.emit(HOSTED_ANALYTICS_CHANGED_EVENT_V1, { v: 1, subscriptionId: watch.subscriptionId });
                        }
                        await vi.waitFor(() => expect(invalidate).toHaveBeenCalledTimes(2));
                    } finally { await subscription.dispose(); }
                    return;
                }
                const connected = new Promise<import('socket.io').Socket>(resolve => channel.server.once('connection', resolve));
                const subscription = await context.services.actions.observe('artifact.get', { artifactId }, invalidate).catch(settle);
                nested = { view: subscription && 'dispose' in subscription ? { observing: true } : subscription };
                if (!subscription || !('dispose' in subscription)) return;
                const peer = await connected;
                expect(peer.handshake.auth.token).toBe(requester.token);
                expect(invalidate).toHaveBeenCalledTimes(0);
                const emit = (kind: string, entityId: string, cursor: number) => new Promise<void>(resolve => {
                    peer.emit('update', { id: `row-${cursor}`, createdAt: cursor, seq: cursor, body: {
                        t: 'account-change', rows: { v: 1, after: cursor - 1, page: { full: false, nextCursor: cursor,
                            changes: [{ cursor, kind, entityId, changedAt: cursor }] } },
                    } });
                    peer.emit('fx56-delivered', resolve);
                });
                await emit('artifact', 'other-view', 1);
                await emit('account', artifactId, 2);
                expect(invalidate).toHaveBeenCalledTimes(0);
                await emit('artifact', artifactId, 3);
                expect(invalidate).toHaveBeenCalledTimes(1);
                // A View saved while the connection was down is read again once it is back.
                const reconnected = new Promise<void>(resolve => channel.server.once('connection', () => resolve()));
                peer.conn.close();
                await reconnected;
                await vi.waitFor(() => expect(invalidate).toHaveBeenCalledTimes(2), { timeout: 5_000 });
                await subscription.dispose();
            } finally { await channel.close(); }
            return;
        }
      const view = await context.services.actions.execute('artifact.get', { artifactId }).catch(settle);
      nested = { view };
      const source = await context.services.actions.execute({ pluginId: 'happier.analytics-views', localId: 'read' },
        { artifactId, source: true }).catch(settle);
      nested = { view, source };
    }, () => ({ serverIdentityId, materializationRef: { pluginId: 'happier.analytics-views', machineId,
      materializationId: 'fixture-materialization' } }), () => ({ serverId: serverIdentityId, machineId }),
    undefined, owners, 'safe', undefined, { localId: 'read', surfaces: ['agent', 'plugin'], onInput: input => { invocationInput = input; } });
    const lease: PluginRuntimeRegistryLease = { registry: runtime, source: 'ephemeral',
      durableRevision: runtime.durableRevision ?? -1, release: async () => {} };
    // The daemon Session Account path invokes the contributed Action with the
    // requester's credentials and its admitted, projected root.
    const invoke = createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease: async () => lease });
    const outerExecutor = createActionExecutor({
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'action.invoke': ['agent'] } }),
      ...createUnavailableActionTransportDeps(),
      actionAutomations: createEmptyActionAutomationPort(requesterId),
      invokeContributedAction: request => invoke(request, requester),
    });
    const sessionChildren: string[] = [];
    const readView = async (authorization: ExternalActionExecutionAuthorizationV1) => {
      nested = {};
      const outer: ActionExecutorContext = {
        // The daemon Session Account Action executor's re-entry: a contributed child
        // is admitted again by the requester's executor under the requester's policy.
        executeOrdinaryChildAction: (childId, childInput, options) => {
          sessionChildren.push(childId);
          return outerExecutor.execute(childId, childInput, { ...outer,
            ...(options?.actionRequestId ? { actionRequestId: options.actionRequestId } : {}),
            ...(options?.externalActionTarget ? { externalActionTarget: options.externalActionTarget } : {}),
            ...(options?.signal ? { signal: options.signal } : {}) });
        },
        surface: 'agent', authority: 'account_automation', serverId: serverIdentityId, serverIdentityId,
        runtimeAccountId: authorization.binding.accountId,
        defaultSessionId: 'viewer-agent-session', defaultSessionMachineId: machineId,
        actionRequestId: authorization.binding.requestId, sessionListAccess: 'led_subtree',
        actionCaller: { kind: 'session', sessionId: 'viewer-agent-session', starterDepth: 0, turnDepth: 0 },
        approvalProfileId: null, approvalProfileTeamOrGroupDerived: false,
        callerPermissionMode: 'default', causalPermissionAuthority: null,
        sessionInputSource: { sourceSessionId: 'viewer-agent-session', sourceTurnId: 'viewer-turn', via: 'action' },
        externalActionExecutionAuthorization: authorization, externalActionTarget: target,
        signExternalActionApprovalInput: ({ actionId, input, target: signedTarget, requesterConfirmation }) =>
          signExternalActionApprovalInputV1({ authorizationToken: authorization.token, actionId, input,
            target: signedTarget, privateKey: keyPair.secretKey,
            ...(requesterConfirmation ? { requesterConfirmation } : {}) }),
      };
      const outcome = await outerExecutor.execute('action.invoke', {
        action: { pluginId: 'happier.analytics-views', localId: 'read' }, input: { artifactId, includeTrust: true },
      }, outer);
      return { outcome, nested };
    };
    try {
      await runWithServerHttpBaseUrl(home, async () => {
        const viewed = await readView(admitted!);
        expect(viewed, JSON.stringify(viewed)).toMatchObject({
          outcome: { ok: true }, nested: { view: { artifact: { artifactId, body } }, source: { surface: 'agent' } },
        });
        expect(
          bearers.filter((bearer) => bearer === `Bearer ${installed.token}`),
        ).toEqual([]);
        observeView = createRequesterCurrentnessSocketHarness;
        const observed = await readView(admitted!);
        expect(observed, JSON.stringify(observed)).toMatchObject({
          outcome: { ok: true }, nested: { view: { observing: true } },
        });
        expect(sessionChildren).toEqual(['action.invoke']);
        const foreignObserver = await readView(rootFor('foreign-actor'));
        expect(foreignObserver, JSON.stringify(foreignObserver)).toMatchObject({
          nested: { view: { pluginError: 'plugin_action_read_observation_unavailable' } },
        });
        observeHostedSource = true;
        const hostedSource = await readView(admitted!);
        expect(hostedSource, JSON.stringify(hostedSource)).toMatchObject({
          outcome: { ok: true }, nested: { view: { observing: true } },
        });
        const foreignHostedSource = await readView(rootFor('foreign-actor'));
        expect(foreignHostedSource).toMatchObject({
          nested: { view: { pluginError: 'plugin_action_read_observation_unavailable' } },
        });
        observeView = undefined;
        // The contributed child ran through the requester's Session executor re-entry.
        expect(sessionChildren).toEqual(['action.invoke']);
        // Another person's root without admitted custody gets a typed refusal
        // and never borrows the installed Account.
        bearers.length = 0;
        const foreign = await readView(rootFor('foreign-actor'));
        expect(foreign, JSON.stringify(foreign)).toMatchObject({ nested: { view: { pluginError: 'artifact_encryption_material_unavailable' } } });
        expect(
          bearers.filter((bearer) => bearer === `Bearer ${installed.token}`),
        ).toEqual([]);
      });
    } finally {
      await owners.dispose();
      restoreHttp();
      await app.close();
    }
  });
});
