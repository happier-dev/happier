import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import type { PluginSurfaceActionDispatchOutcome } from '@/components/plugins/surfaces/actionFailure';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

export async function runDesignPreviewAction(scope: ServerAccountScope, action: 'read' | 'update' | 'previewList' | 'previewPublish' | 'previewFreeze' | 'builtList' | 'builtRead' | 'builtSave' | 'screenshot',
    input: PluginUiJsonValueV1, isCurrent: () => boolean, signal?: AbortSignal,
    options?: Readonly<{ waitForAccountReadiness?: true; machineId?: string }>): Promise<PluginSurfaceActionDispatchOutcome> {
    const [design, dispatcher, credential, frontDoor] = await Promise.all([
        import('@happier-dev/plugins-design/action-ids'), import('@/components/plugins/surfaces/launchPluginSurfaceAction'),
        import('@/sync/domains/scope/serverCredentialAccountScope'), import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'),
    ]);
    const resolution = await credential.resolveServerCredentialAccountScope(scope.serverId);
    if (!isCurrent() || resolution.kind !== 'bound' || resolution.scope.accountId !== scope.accountId) {
        return { ok: false as const, code: 'action_account_scope_changed', reason: 'action_account_scope_changed' };
    }
    const actionAccountLifetime = credential.captureServerCredentialAccountScopeLifetime(resolution);
    const machineId = options?.machineId;
    const { outcome } = await dispatcher.launchPluginSurfaceAction({
        action: { pluginId: design.DESIGN_PLUGIN_ID, localId: design.DESIGN_ACTION_IDS[action] },
        input,
        actionAccountLifetime,
        ...(machineId ? { contributedAction: { machineId, serverId: scope.serverId, accountLifetime: actionAccountLifetime } } : {}),
        hostAction: { execute: frontDoor.createFrontDoorActionExecute(), context: { surface: 'ui', authority: 'present_user',
            serverId: scope.serverId, expectedAccountId: scope.accountId,
            ...(machineId ? { externalActionTarget: { kind: 'machine', machineId } } : {}) } },
        clientAction: {},
        waitForAccountReadiness: options?.waitForAccountReadiness,
        signal,
        isCurrent: () => isCurrent() && actionAccountLifetime.isCurrent(),
    });
    return outcome;
}
