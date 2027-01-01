import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { SessionCreationImmutableRecipeV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readSessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';

import { readSessionStartAccount, type SessionStartAccount } from '@/components/sessions/new/startAs/sessionStartAccount';
import { joinServiceTitle } from '@/components/settings/connectedServices/model/resolveConnectedServicesAuthLabel';
import { useProjectedQualifiedConnectedAccountTargetPresentations } from '@/hooks/server/connectedServices/useProjectedQualifiedConnectedAccountTargetPresentations';
import { readConnectedAccountRouteBindings } from '@/providers/session/readSessionConnectedAccountRouteBindings';
import { connectedAccountRouteLabel, resolveSessionRoutePresentation } from '@/providers/session/resolveSessionRoutePresentation';
import { readConnectedBindingTargets } from '@/sync/domains/connectedServices/resolveSessionUsageAccount';
import type { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { t } from '@/text';

/**
 * The account a Session started with, from the choices recorded at its creation and through the route owner that named
 * it in the composer. The names are the viewer's own, so only the Session's owner gets one.
 */
export function useSessionStartedAccount(input: Readonly<{
    birth: SessionCreationImmutableRecipeV1;
    metadata: ReturnType<typeof readSessionOwnerMetadataView>;
    serverId: string;
    ownsSession: boolean;
}>): SessionStartAccount | null {
    const { metadata, ownsSession } = input;
    const bindings = ownsSession ? input.birth.connectedServices : null;
    const selection = input.birth.modelSelection?.ref ?? null;
    const targets = React.useMemo(() => readConnectedBindingTargets(bindings), [bindings]);
    const { presentationsByKey, serviceTitleByKey } = useProjectedQualifiedConnectedAccountTargetPresentations(input.serverId, targets);
    return React.useMemo(() => {
        if (!ownsSession) return null;
        const nameOf = (key: string) => presentationsByKey[key] ? connectedAccountRouteLabel(presentationsByKey[key]) : null;
        const names = Object.entries(bindings?.bindingsByServiceId ?? {}).filter(([, binding]) => binding.source !== 'native')
            .map(([key, binding]) => {
                // A shared account's own name isn't held here.
                if (binding.source !== 'connected') return t('teams.credentials.title');
                const name = nameOf(key);
                return name && joinServiceTitle(serviceTitleByKey[key] ?? '', name);
            });
        const native = {
            label: (names.length > 1 ? t('connectedServices.authChip.connectedCountLabel', { count: names.length }) : names[0]) ?? '',
            authSource: names.length === 0 ? 'native' as const : names.every(Boolean) ? 'connected' as const : 'unknown' as const,
            connectedCount: names.length,
        };
        const provider = readSessionProviderBindingMetadataV1(metadata);
        const routeBinding = readConnectedAccountRouteBindings({ selection, bindings, projection: null })[0];
        const routeTarget = routeBinding && targets.find(({ target }) => sameStrictJsonValue(target, routeBinding.target));
        const route = resolveSessionRoutePresentation({
            phase: 'draft', selection, native,
            sources: provider ? [{ connectionId: provider.connectionId, ...provider.displaySnapshot }] : undefined,
            selectedConnectedAccountBinding: routeBinding,
            connectedAccountTargetLabels: routeTarget ? [{ target: routeBinding.target, label: nameOf(routeTarget.key) }] : undefined,
        });
        return readSessionStartAccount({ route, modelId: selection?.modelId, native, bindings });
    }, [bindings, metadata, ownsSession, presentationsByKey, selection, serviceTitleByKey, targets]);
}
