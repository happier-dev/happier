import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { manifest } from '@happier-dev/plugins-review-deepsec';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { createDaemonPluginDevelopmentRootsOwner } from '@/plugins/daemon/developmentRoots';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import { createPluginReloadController } from './controller';
import { createDaemonPluginRegistryRuntimeLifecycle } from './registryRuntimeLifecycle';

it('returns the native worker’s Review Count to a guest in their own Session after daemon runtime publication', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-review-count-lifecycle-'));
    const controller = createPluginReloadController({ happyHomeDir });
    const developmentRoots = createDaemonPluginDevelopmentRootsOwner({
        happyHomeDir,
        submitObservation: async () => { throw new Error('Unexpected plugin source observation'); },
    });
    try {
        const action = { pluginId: manifest.id, localId: 'count' };
        const target = { kind: 'session' as const, sessionId: 'guest-session' };
        const requestId = 'guest-count';
        const input = { cwd: happyHomeDir, options: {} };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'home-admitted-request', binding: {
                accountId: 'guest', custodianAccountId: 'owner',
                authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
                serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
                actionId: ACTION_INVOKE_ACTION_ID_V1, contributedActionId: formatQualifiedPluginActionId(action),
                requestId, target, admittedMachineRole: 'use',
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input: { action, input } }),
            },
        });
        const store = createPluginRegistryStateStore({
            happyHomeDir,
            runtimeLifecycle: createDaemonPluginRegistryRuntimeLifecycle({
                happyHomeDir, reloadController: controller,
                resolveDevelopmentSourceAuthority: developmentRoots.resolveDevelopmentSourceAuthority,
                // Stand in for the native worker, whose files differ from the daemon's files.
                async executeNativeReviewCount(request) {
                    if (request.count.requesterAccountId !== 'guest') throw new Error('Unexpected native worker account');
                    return { count: 7, unit: 'files' };
                },
            }),
        });
        await store.refreshRuntime([action.pluginId]);
        const active = await controller.acquireRuntimeRegistry();
        try {
            await active.registry.activateContributionsOnDemand([{ ...action, family: 'actions' }]);
            const result = await active.registry.targetActionInvocations?.invoke({
                ...action, input, surface: 'ui', invocationAuthority: 'present_user',
                approvalContext: {
                    surface: 'ui', authority: 'present_user', runtimeAccountId: 'guest',
                    serverId: 'home', serverIdentityId: 'home', actionRequestId: requestId,
                    externalActionTarget: target, externalActionExecutionAuthorization: authorization,
                },
            });
            expect(result, JSON.stringify({ result, diagnostics: active.registry.pluginDiagnosticsByPluginId[action.pluginId] }))
                .toMatchObject({ status: 'executed', value: { count: 7, unit: 'files' } });
        } finally {
            await active.release();
        }
    } finally {
        try { await Promise.all([controller.shutdown(), developmentRoots.stop()]); }
        finally { await rm(happyHomeDir, { recursive: true, force: true }); }
    }
});
