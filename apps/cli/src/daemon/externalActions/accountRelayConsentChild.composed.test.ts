import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { describe, expect, it, vi } from 'vitest';
import { logger } from '@/ui/logger';
import { runTracedExternalActionStage } from './externalActionPhase';
import { defineProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import { createActionExecutor, createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { fingerprintPluginAccountActionConfirmation } from '@happier-dev/protocol/plugins/actions/invocation';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { recordPresentUserApprovalV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createCommittedContributedActionDefinitionLister, createCommittedContributedActionInvoker, createCommittedContributedActionSchemaReader } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createAdmittedTargetedOperationExecutionHandle, createPluginInvocationActionsService, projectContributedActionExecuteResult, type InvokeContributedAction } from '@/plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createExternalActionRuntime, publishAccountExternalActionRuntime } from './externalActionRuntime.testkit';

describe('Account relay consent at a contributed child admission', () => {
  it('keeps a default-only CLI confirmation marker out of Account relay consent admission', async () => {
    let effects = 0;
    const runtime = createExternalActionRuntime('global', 'acme.account', () => { effects++; },
      () => null, () => null, undefined, undefined, 'safe', undefined,
      { surfaces: ['cli'], executionTarget: 'account', sourceCustody: {
        kind: 'account_release', pluginId: 'acme.account', version: '1.0.0', archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
      } });
    const published = await publishAccountExternalActionRuntime(runtime);
    const list = createCommittedContributedActionDefinitionLister({
      tryAcquireRuntimeRegistryLease: () => tryAcquireAuthoritativePluginRuntimeRegistryLease({ controller: published.controller }),
    });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      listContributedActionDefinitions: list, readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
      invokeContributedAction: createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease: published.acquire }),
    });
    const input = { action: { pluginId: 'acme.account', localId: 'inspect' }, input: {} };
    const context = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: 'alice', serverId: 'home', serverIdentityId: 'home', actionRequestId: 'read-results',
      externalActionTarget: { kind: 'machine', machineId: 'machine', project: { machineId: 'machine', directory: '/workspace' } },
    } satisfies Parameters<typeof executor.execute>[2];
    try {
      expect(await executor.execute('action.invoke', input, context)).toMatchObject({ ok: true });
      expect(await executor.execute('action.invoke', input, { ...context,
        presentUserConfirmation: { actionId: 'action.invoke' },
      })).toMatchObject({ ok: true });
      expect(effects).toBe(2);
    } finally { await published.dispose(); }
  });

  it.each([
    { scenario: 'matching Account', bindingAccountId: 'alice', confirmationAccountId: 'alice', allowed: true },
    { scenario: 'matching Account with unrelated retained parent', bindingAccountId: 'alice', confirmationAccountId: 'alice', allowed: true, change: 'parent' },
    { scenario: 'approved version differs', bindingAccountId: 'alice', confirmationAccountId: 'alice', allowed: true, change: 'version' },
    { scenario: 'approved source differs', bindingAccountId: 'alice', confirmationAccountId: 'alice', allowed: true, change: 'source' },
    { scenario: 'approved declaration absent', bindingAccountId: 'alice', confirmationAccountId: 'alice', allowed: true, change: 'declaration' },
    { scenario: 'approved surface policy changed', bindingAccountId: 'alice', confirmationAccountId: 'alice', allowed: true, change: 'surface' },
    { scenario: 'binding belongs to another Account', bindingAccountId: 'bob', confirmationAccountId: 'alice', allowed: false },
    { scenario: 'confirmation belongs to another Account', bindingAccountId: 'alice', confirmationAccountId: 'bob', allowed: false },
    { scenario: 'fingerprint differs', bindingAccountId: 'alice', confirmationAccountId: 'alice', allowed: false, change: 'fingerprint' },
    { scenario: 'approved input differs', bindingAccountId: 'alice', confirmationAccountId: 'alice', allowed: false, change: 'input' },
    { scenario: 'binding request differs', bindingAccountId: 'alice', confirmationAccountId: 'alice', allowed: false, change: 'binding' },
  ])('binds carried consent to the runtime Account: $scenario', async ({ bindingAccountId, confirmationAccountId, allowed, change }) => {
    const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    const previousTrace = process.env.HAPPIER_WEB_LATENCY_TRACE;
    process.env.HAPPIER_WEB_LATENCY_TRACE = '1';
    const requestId = '31de1189-990e-4baf-b1f4-6a31e89cc41e';
    let effects = 0;
    const sourceCustody = { kind: 'account_release', pluginId: 'acme.account', version: '1.0.0',
      archiveDigestSha256: `sha256:${'a'.repeat(64)}` } as const;
    const runtime = createExternalActionRuntime('global', 'acme.account', () => { effects++; },
      () => null, () => null, undefined, undefined, 'writesRemote', undefined,
      { surfaces: change === 'surface' ? ['cli'] : ['plugin'], executionTarget: 'account', sourceCustody });
    const published = await publishAccountExternalActionRuntime(runtime);
    const list = createCommittedContributedActionDefinitionLister({
      tryAcquireRuntimeRegistryLease: () => tryAcquireAuthoritativePluginRuntimeRegistryLease({ controller: published.controller }),
    });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      listContributedActionDefinitions: list, readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
      invokeContributedAction: createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease: published.acquire }),
    });
    const input = { action: { pluginId: 'acme.account', localId: 'inspect' }, input: {} };
    const target = { kind: 'machine', machineId: 'machine-local' } as const;
    const inputDigest = fingerprintPluginAccountActionConfirmation({
      input: change === 'input' ? { ...input, input: { changed: true } } : input, pluginId: 'acme.account',
      pluginVersion: change === 'version' ? '0.9.0' : runtime.manifest.version,
      sourceCustody: change === 'source' ? { ...sourceCustody, archiveDigestSha256: `sha256:${'b'.repeat(64)}` } : sourceCustody,
      declaration: change === 'declaration' ? undefined : runtime.manifest.contributes?.actions?.[0] });
    if (!inputDigest) throw new Error('Expected portable Account consent fingerprint');
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'account-relay-proof', binding: {
      serverIdentityId: 'account-home', accountId: bindingAccountId, custodianAccountId: bindingAccountId,
      authentication: { kind: 'account', tokenEpoch: 0 }, installationId: 'account-installation',
      machineId: target.machineId, actionId: 'action.invoke', requestId: change === 'binding' ? 'another-request' : requestId,
      requestEnvelopeDigest: 'A'.repeat(43), target,
    } });
    const installation = installationKeyPairFixture();
    try {
      const context = {
        surface: 'plugin', authority: 'account_automation', actionCaller: { kind: 'plugin', pluginId: 'acme.parent' },
        runtimeAccountId: 'alice', serverId: 'account-home', serverIdentityId: 'account-home',
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
          [formatQualifiedPluginActionId(input.action)]: { approvalRequiredSurfaces: ['plugin'] },
        } }),
        actionRequestId: requestId, externalActionExecutionAuthorization: authorization, externalActionTarget: target,
        ...(change === 'parent' ? { hostReviewedChild: createHostReviewedChildPortV1({
          actionId: 'action.invoke', input: { action: { pluginId: 'acme.other', localId: 'run' }, input: {} },
          context: { surface: 'plugin', runtimeAccountId: 'alice' }, reviewAdmitted: true,
        }) } : {}),
        signExternalActionApprovalInput: ({ actionId, input: signedInput, target: signedTarget, requesterConfirmation }) =>
          signExternalActionApprovalInputV1({ authorizationToken: authorization.token, actionId,
            input: signedInput, target: signedTarget, requesterConfirmation, privateKey: installation.secretKey }),
        presentUserConfirmation: { actionId: 'action.invoke', requestId,
          accountId: confirmationAccountId, serverId: 'account-home', target, inputDigest: change === 'fingerprint' ? 'another-fingerprint' : inputDigest },
      } satisfies Parameters<typeof executor.execute>[2];
      if (change === 'surface') {
        const { presentUserConfirmation: _confirmation, ...withoutConsent } = context;
        expect(await executor.execute('action.invoke', input, withoutConsent)).toMatchObject({
          ok: false, errorCode: 'plugin_action_unavailable',
        });
        expect(effects).toBe(0);
      }
      const result = await runTracedExternalActionStage('action.invoke', requestId, 'contributed.target_invoke',
        () => executor.execute('action.invoke', input, context));
      const mismatchField = change === 'fingerprint' || change === 'input' ? 'fingerprint_source' : change ?? 'account';
      expect(result).toMatchObject(allowed ? { ok: true }
        : { ok: false, errorCode: 'plugin_action_current_intent_mismatch',
          details: { actionHandlerInvocation: 'notStarted',
            details: { currentIntentMismatch: { field: mismatchField } } } });
      if (!allowed) expect(projectContributedActionExecuteResult(result)).toMatchObject({ actionHandlerInvocation: 'notStarted' });
      if (!allowed) expect(diagnostic.mock.calls).toContainEqual(['[PluginAction] Current intent refused', {
        actionId: 'action.invoke', rootRequestId: requestId,
        code: 'plugin_action_current_intent_mismatch', lookupBranch: 'account_confirmation', field: mismatchField,
        hasConfirmation: true, hasApproval: false,
      }]);
      expect(JSON.stringify(diagnostic.mock.calls)).not.toContain(inputDigest);
      expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('account-relay-proof');
      expect(effects).toBe(allowed ? 1 : 0);
      if (allowed) {
        expect(await executor.execute('action.invoke', input, context)).toMatchObject({ ok: false,
          errorCode: 'plugin_action_current_intent_mismatch',
          details: { actionHandlerInvocation: 'notStarted', details: { currentIntentMismatch: { field: 'child_proof' } } } });
        expect(effects).toBe(1);
      }
    } finally {
      if (previousTrace === undefined) delete process.env.HAPPIER_WEB_LATENCY_TRACE;
      else process.env.HAPPIER_WEB_LATENCY_TRACE = previousTrace;
      diagnostic.mockRestore(); await published.dispose();
    }
  });

  it.each(['safe', 'writesRemote'] as const)('admits a different %s child under its own policy and consent', async dangerLevel => {
    let effects = 0;
    let approvals = 0;
    let stored: TargetActionApprovalRequestV1 | null = null;
    const runtime = createExternalActionRuntime('global', 'acme.child', () => { effects++; },
      () => null, () => null, undefined, undefined, dangerLevel, undefined, {
        // An Action that only plugins can call is a hidden step without a setting of its own; Agents can call this one too.
        surfaces: ['plugin', 'agent'], executionTarget: 'account', approvalInputCustody: 'live_only',
        sourceCustody: { kind: 'account_release', pluginId: 'acme.child', version: '1.0.0', archiveDigestSha256: `sha256:${'a'.repeat(64)}` } });
    const published = await publishAccountExternalActionRuntime(runtime);
    const parentRuntime = createExternalActionRuntime('global', 'acme.parent', undefined, undefined, undefined, undefined, undefined, 'safe', undefined, { localId: 'assign' });
    const parentHome = await mkdtemp(join(tmpdir(), 'account-relay-parent-'));
    const parentController = createPluginReloadController({ happyHomeDir: parentHome });
    const parentLease = await parentController.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () => parentRuntime });
    await parentLease.release();
    const parentOccurrence = parentController.readCurrentPluginOccurrenceId!('acme.parent');
    if (!parentOccurrence) throw new Error('Expected the published parent occurrence');
    const lifetime = new AbortController();
    const artifactId = 'child-own-consent';
    let ready!: () => void;
    const created = new Promise<void>(resolve => { ready = resolve; });
    const read = async () => stored;
    const update = async ({ request }: { request: TargetActionApprovalRequestV1 }) => {
      if (!stored) throw new Error('Expected the child approval');
      const admitted = admitTargetActionApprovalTransition(stored, request);
      if (admitted.ok) stored = TargetActionApprovalRequestV1Schema.parse(request);
      return admitted;
    };
    const invoke = createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease: published.acquire,
      requestCurrentIntent: createTargetActionCurrentIntentAdapter({
        // Only Artifact storage/change delivery is supplied. The original live
        // waiter and authenticated decision Action owner remain real.
        create: async request => { approvals++; stored = request; return { artifactId, request }; },
        read, update, subscribeChanges: () => { ready(); return { dispose() {} }; },
      }) });
    const invokeContributedAction: InvokeContributedAction = async request => projectContributedActionExecuteResult(await invoke({
      action: request.action, input: request.input, signal: request.signal,
      context: { ...request.approvalContext, surface: request.surface, authority: 'account_automation', actionCaller: request.initiatingActionCaller },
    }));
    const childOccurrence = runtime.readPluginOccurrenceId!('acme.child')!;
    const operation = createAdmittedTargetedOperationExecutionHandle({
      action: { pluginId: 'acme.child', localId: 'inspect' }, targetOccurrenceId: parentOccurrence,
      identity: { target: { pluginId: 'acme.parent' },
        point: { pointId: 'sources', protocol: { id: 'acme.parent/inspect', version: 1 } },
        contributor: { pluginId: 'acme.child', contributionId: 'primary', occurrenceId: childOccurrence,
          sourceCustody: { kind: 'account_release', pluginId: 'acme.child', version: '1.0.0', archiveDigestSha256: `sha256:${'a'.repeat(64)}` } }, role: 'inspect' },
      targetProtocol: { role: 'inspect', input: { kind: 'contributorDefined' }, resultSchema: defineProtocolJsonValue() },
    });
    const parentInput = { action: { pluginId: 'acme.parent', localId: 'assign' }, input: { issue: 'ISSUE-42' } };
    const approval = recordPresentUserApprovalV1({ actionId: 'action.invoke', input: parentInput,
      requestId: 'parent-request', decidingAccountId: 'alice', requestSurface: 'ui' });
    const service = createPluginInvocationActionsService({
      seed: { plugin: { id: 'acme.parent', version: '1.0.0' }, contribution: { id: 'assign', qualifiedId: 'acme.parent/actions/assign' },
        occurrenceId: parentOccurrence, sourceCustody: { kind: 'development', registeredRootId: 'parent-root' },
        resolveCurrentPluginMaterializationRef: createPluginActionCallerMaterializationFixture('acme.parent').resolveCurrentPluginMaterializationRef,
        surface: 'plugin', signal: lifetime.signal, isOccurrenceCurrent: () => parentController.isPluginOccurrenceCurrent!('acme.parent', parentOccurrence),
        approvalContext: { surface: 'ui', authority: 'account_automation', actionRequestId: 'parent-request', runtimeAccountId: 'alice',
          actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: dangerLevel === 'writesRemote'
            ? { [formatQualifiedPluginActionId({ pluginId: 'acme.child', localId: 'inspect' })]: { approvalRequiredSurfaces: ['plugin'] } } : {} }),
          serverId: 'parent-home', expectedContributedActionOccurrenceId: parentOccurrence, presentUserApproval: approval,
          presentUserConfirmation: { actionId: 'action.invoke', requestId: 'parent-request', accountId: 'alice',
            serverId: 'parent-home', inputDigest: approval.inputDigest } },
      },
      actionExecutor: createActionExecutor(createUnavailableActionTransportDeps()), invokeContributedAction,
    });
    try {
      const pending = service.executeAdmittedTargetedOperation(operation, {});
      void pending.catch(() => undefined);
      if (dangerLevel === 'writesRemote') {
        await Promise.race([created, pending.then(() => { throw new Error('Child executed before its own consent'); })]);
        expect({ effects, approvals }).toEqual({ effects: 0, approvals: 1 });
        expect(stored).toMatchObject({ status: 'open', qualifiedActionId: formatQualifiedPluginActionId({ pluginId: 'acme.child', localId: 'inspect' }) });
        const decider = createActionExecutor({ ...createUnavailableActionTransportDeps(),
          targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update }) });
        expect(await decider.execute('approval.request.decide', { artifactId, decision: 'approve' },
          { surface: 'ui', authority: 'present_user', runtimeAccountId: 'alice' })).toMatchObject({ ok: true });
      }
      await expect(pending).resolves.toMatchObject({ surface: 'plugin' });
      expect({ effects, approvals }).toEqual({ effects: 1, approvals: dangerLevel === 'safe' ? 0 : 1 });
      if (dangerLevel === 'writesRemote') expect(stored).toMatchObject({ status: 'executed', execution: { ok: true } });
    } finally { lifetime.abort(); await published.dispose(); await parentController.shutdown(); await rm(parentHome, { recursive: true, force: true }); }
  });
});
