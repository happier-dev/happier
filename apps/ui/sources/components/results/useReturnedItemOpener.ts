import * as React from 'react';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ReturnedItemReferenceV1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';
import { projectPluginUiOpenSurfaceFailureCauseV1, type PluginUiOpenSurfaceRequestV1 } from '@happier-dev/protocol/plugins/ui';

import {
    usePluginSurfaceDestinationNavigationBinding,
    type PluginSurfaceDestinationNavigationBinding,
} from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import type { ReturnedResultsItem } from './ReturnedResults';

/** Why it didn't open, in the App's words for that refusal. */
async function describeOpenRefusal(failure: Extract<ActionExecuteResult, { ok: false }>): Promise<Readonly<{ reason: string }>> {
    const { resolveActionExecutionFailureMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
    return { reason: resolveActionExecutionFailureMessage(failure, t('common.unavailable')) ?? t('common.unavailable') };
}

async function openDestination(navigation: PluginSurfaceDestinationNavigationBinding, scope: ServerAccountScope,
    request: PluginUiOpenSurfaceRequestV1): Promise<true | Readonly<{ reason: string }>> {
    const opened = await navigation.openSurface(request, scope);
    return opened.ok || describeOpenRefusal({ ok: false, errorCode: opened.code, error: opened.reason,
        failureCause: projectPluginUiOpenSurfaceFailureCauseV1(opened.reason) });
}

/** The source decides who may see it: this only takes the person there. False: there was nothing to open. */
async function openReturnedItem(reference: ReturnedItemReferenceV1, serverId: string,
    navigation: PluginSurfaceDestinationNavigationBinding | null,
    scope: ServerAccountScope | null): Promise<boolean | Readonly<{ reason: string }>> {
    switch (reference.kind) {
        case 'pull_request': {
            const { requestOpenExternalUrl } = await import('@/utils/url/requestOpenExternalUrl');
            return requestOpenExternalUrl(reference.url, { serverId });
        }
        case 'source_item': {
            const { address } = reference;
            if (address.kind === 'plugin') {
                if (!scope || !navigation) return false;
                return openDestination(navigation, scope, address.open);
            }
            if (scope && navigation) {
                const [{ createFrontDoorActionExecute }, triage] = await Promise.all([
                    import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'), import('@happier-dev/triage-protocol/v1'),
                ]);
                const resolved = await createFrontDoorActionExecute()(ACTION_INVOKE_ACTION_ID_V1, {
                    action: triage.TRIAGE_RESOLVE_RESOURCE_ACTION_REF_V1,
                    input: { v: 1, kind: 'conversationAmongLinks', links: [{ url: address.url }] },
                }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: scope.accountId })
                    .catch(() => null);
                if (resolved?.ok) {
                    const result = triage.TriageResolveResourceActionResultV1Schema.safeParse(resolved.result);
                    if (result.success && result.data.kind === 'resolved') {
                        const { pluginId, localId, subPath } = triage.buildTriageEntryPageV1(result.data.entryRef);
                        return openDestination(navigation, scope, { destination: { pluginId, localId }, subPath });
                    }
                }
            }
            const { requestOpenExternalUrlResult } = await import('@/utils/url/requestOpenExternalUrl');
            const opened = await requestOpenExternalUrlResult(address.url, { serverId, expectedAccountId: scope?.accountId });
            if (!opened.ok) return describeOpenRefusal(opened);
            return typeof opened.result === 'object' && opened.result !== null
                && 'status' in opened.result && opened.result.status === 'opened';
        }
    }
}

type ReturnedItemOpening = Pick<ReturnedResultsItem, 'sourceName' | 'onOpen'>;
const NOT_AN_ITEM: ReturnedItemOpening = Object.freeze({});

/**
 * How an item of another source opens, the same way wherever it stands: a worker's report, a list of what came back,
 * its own address. Anything else gets nothing from it. Without a Home nothing opens.
 */
export function useReturnedItemOpener(serverId: string | null | undefined, references: readonly ReturnedResultsItem['reference'][]) {
    const navigation = usePluginSurfaceDestinationNavigationBinding();
    const needsScope = navigation !== null && references.some(reference => reference.kind === 'source_item');
    const { binding } = useServerCredentialAccountScopeBinding(needsScope ? serverId : null);
    return React.useCallback((reference: ReturnedResultsItem['reference']): ReturnedItemOpening => {
        if (reference.kind !== 'source_item' && reference.kind !== 'pull_request') return NOT_AN_ITEM;
        const plugin = reference.kind === 'source_item' && reference.address.kind === 'plugin' ? reference.address.open.destination.pluginId : null;
        const opens = serverId && (plugin === null || (binding && navigation));
        return {
            sourceName: plugin !== null && binding ? navigation?.projection?.installedPackagesById[plugin]?.displayName : undefined,
            onOpen: opens ? () => reference.kind === 'source_item' && binding && !binding.isCurrent()
                ? false : openReturnedItem(reference, serverId, navigation, binding?.scope ?? null) : undefined,
        };
    }, [binding, navigation, serverId]);
}
