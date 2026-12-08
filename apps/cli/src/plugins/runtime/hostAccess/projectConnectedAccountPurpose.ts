import type { ConnectedAccountPurposeDeclarationV1, PluginHostAccessRequestV2 } from '@happier-dev/protocol';
import { PluginHostAccessRequestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';

export type ConnectedAccountPurposeHostAccessRequest = Readonly<{
    request: PluginHostAccessRequestV2;
    required: boolean;
}>;

/**
 * Long-lived contribution purposes use the existing HostAccess policy owner,
 * just like action/hook request ids. `required` on the purpose describes
 * whether the consumer can operate unbound; it is not a second install-time
 * permission choice, so these bounded requests are policy-required while the
 * selected account/group itself may remain absent.
 */
export function projectConnectedAccountPurposeDeclarationsToHostAccess(
    declarations: readonly ConnectedAccountPurposeDeclarationV1[],
): readonly ConnectedAccountPurposeHostAccessRequest[] {
    return Object.freeze(declarations.map((declaration) => {
        const request = PluginHostAccessRequestV2Schema.parse({
            id: declaration.purpose,
            capability: 'connectedAccounts' as const,
            reason: 'Use the contribution-declared Connected Account purpose',
            scope: {
                serviceRefs: [declaration.service],
                operations: ['select' as const, 'use' as const],
                ...(declaration.materializationKinds !== undefined
                    ? { materializationKinds: [...declaration.materializationKinds] }
                    : {}),
            },
        });
        if (request.capability !== 'connectedAccounts') {
            throw new Error('Connected Account purpose projection produced an invalid capability');
        }
        Object.freeze(request.scope.serviceRefs);
        Object.freeze(request.scope.operations);
        if (request.scope.materializationKinds !== undefined) {
            Object.freeze(request.scope.materializationKinds);
        }
        Object.freeze(request.scope);
        return Object.freeze({
            required: true,
            request: Object.freeze(request),
        });
    }));
}
