import { captureConnectedAccountInvocationPurposeBinding,
    type ConnectedAccountInvocationPurposeBinding } from '@happier-dev/cli-common/connectedAccounts/purposeBinding';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ConnectedAccountsService } from '@happier-dev/plugin-sdk/connected-accounts';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';

export type UiConnectedAccountActionServicesInput = Readonly<{
    pluginId: string;
    actionId?: string;
    actionInput?: unknown;
    sessionId?: string;
    connectedAccountPurposeBinding?: ConnectedAccountInvocationPurposeBinding;
    occurrenceId: string;
    accountLifetime: ActiveServerAccountScopeLifetime;
    signal: AbortSignal;
    isCurrent(): boolean;
    registerRawForRedaction(value: string): void;
}>;

type UiConnectedAccountActionServices = Required<Pick<ConnectedAccountsService, 'resolveSelection' | 'runBrokerOperation'>> & Pick<
    ConnectedAccountsService,
    'getBinding' | 'materialize' | 'listAccounts' | 'materializeListedAccount'
>;

/** Account Actions use the incumbent purpose owner, never a native fallback. */
export function createUiConnectedAccountActionServices(
    input: UiConnectedAccountActionServicesInput,
): UiConnectedAccountActionServices {
    let captured: ConnectedAccountInvocationPurposeBinding | undefined;
    if (input.connectedAccountPurposeBinding) {
        try {
            captured = captureConnectedAccountInvocationPurposeBinding(input.connectedAccountPurposeBinding,
                { pluginId: input.pluginId, localId: input.actionId ?? '' });
        } catch (cause) {
            throw new PluginError({ code: 'plugin_connected_account_binding_out_of_scope' }, { cause });
        }
    }
    let implPromise: Promise<UiConnectedAccountActionServices> | null = null;
    const loadImpl = (): Promise<UiConnectedAccountActionServices> => {
        if (!implPromise) {
            implPromise = import('./connectedAccountActionServicesImpl')
                .then((module) => module.createUiConnectedAccountActionServicesImpl(input, captured))
                .catch((error) => {
                    implPromise = null;
                    throw error;
                });
        }
        return implPromise;
    };
    return {
        async resolveSelection(purpose, options) {
            return (await loadImpl()).resolveSelection(purpose, options);
        },
        async getBinding(purpose, options) {
            return (await loadImpl()).getBinding(purpose, options);
        },
        async runBrokerOperation(request, options) {
            return (await loadImpl()).runBrokerOperation(request, options);
        },
        async materialize(purpose, request, options) {
            return (await loadImpl()).materialize(purpose, request, options);
        },
        async listAccounts(request, options) {
            return (await loadImpl()).listAccounts(request, options);
        },
        async materializeListedAccount(request, options) {
            return (await loadImpl()).materializeListedAccount(request, options);
        },
    };
}
