import { expect, it } from 'vitest';

import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { WorkflowAcceptedAuthorizationV1Schema, WorkflowAcceptedOriginV1Schema } from '@happier-dev/protocol/workflows';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createCommittedContributedActionInvoker } from './createCommittedContributedActionDeps';

it('runs a declared metadata read and refuses file content under a Read-only Workflow', async () => {
  const pluginId = 'example.workflow-read-only';
  const settings = normalizeActionsSettingsV1(undefined);
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
    manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { actions: [
      { id: 'read-metadata', title: 'Read metadata', readOnly: true, returnsContent: 'none', scopes: ['global'],
        surfaces: ['agent'], execution: { target: 'daemon' }, dangerLevel: 'safe' },
      { id: 'read-file', title: 'Read file', readOnly: true, returnsContent: 'files', scopes: ['global'],
        surfaces: ['agent'], execution: { target: 'daemon' }, dangerLevel: 'safe' },
    ] } }),
    files: { 'daemon.mjs': `export function activate(api) {
      api.actions.register('read-metadata', async () => ({ size: 4 }));
      api.actions.register('read-file', async () => ({ content: 'file' }));
    }` },
  }], runtimeOptions: {
    scopedActionRuntime: { credentials: null, actionsSettingsProvider: { getActionsSettings: () => settings } },
    resolveCurrentMachineId: () => 'machine',
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId: 'machine' }),
  } });
  try {
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), readActionsSettings: () => settings,
      readApprovalProfile: async profileId => bindApprovalProfileV1([], profileId),
      invokeContributedAction: createCommittedContributedActionInvoker({
        acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry(),
      }),
    });
    const context = (approvalProfileId?: string): ActionExecutorContext => ({
      ...buildWorkflowActionContext({
        runId: 'read-only-workflow',
        authorization: WorkflowAcceptedAuthorizationV1Schema.parse({
          principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
        }),
        origin: WorkflowAcceptedOriginV1Schema.parse({ kind: 'direct', actionPolicy: {
          authority: 'account_automation', approvalProfileId,
        } }),
      }),
      runtimeAccountId: 'reviewer', serverId: 'home', serverIdentityId: 'home', interactivePresentation: 'unavailable',
    });
    const invoke = (localId: string, actionContext: ActionExecutorContext, actionRequestId: string) =>
      executor.execute(ACTION_INVOKE_ACTION_ID_V1, { action: { pluginId, localId }, input: {} }, { ...actionContext, actionRequestId });
    expect(await invoke('read-file', context(), 'ordinary-workflow-file')).toEqual({ ok: true, result: { content: 'file' } });
    const readOnly = context(READ_ONLY_APPROVAL_PROFILE_ID);
    expect(await invoke('read-metadata', readOnly, 'read-only-workflow-metadata')).toEqual({ ok: true, result: { size: 4 } });
    expect(await invoke('read-file', readOnly, 'read-only-workflow-file')).toMatchObject({ ok: false, errorCode: 'plugin_action_unavailable' });
  } finally { await fixture.dispose(); }
});
