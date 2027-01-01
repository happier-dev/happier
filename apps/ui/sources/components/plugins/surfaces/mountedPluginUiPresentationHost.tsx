import * as React from 'react';
import { View, type ViewStyle } from 'react-native';
import { Button as PluginButton } from '@happier-dev/plugin-ui';
import type { PluginUiMachineTarget, PluginUiPresentationHost } from '@happier-dev/plugin-ui/advanced';
import type { SavedSecretChoiceListProps } from '@happier-dev/plugin-ui/components';
import type { HostSessionStartMachine, HostSessionStartSetup } from '@happier-dev/plugin-ui/hostApi';

import { DeploymentWorkbenchAccessObserver, DeploymentWorkbenchAccessSettings } from '@/components/projects/deployments/DeploymentWorkbenchAccess';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { useWaitingMachine } from '@/components/settings/machines/managed/useWaitingMachine';
import { useSessionStartSetupReadiness } from '@/components/sessions/new/useSessionStartSetupReadiness';
import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import { SavedSecretReferenceChoice } from '@/components/ui/forms/valueRefs/SavedSecretPickerModal';
import { areServerAccountScopesEqual, serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { readCurrentProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { selectMostRecentSourceCheckout } from '@/sync/domains/workspaces/workspaceRefs';
import { t } from '@/text';
import { createNativeArtifactCoverPresenter } from '../hostedWeb/NativeArtifactCoverList';
import { ChannelWake } from './ChannelWake';
import { ChannelEmailConsent } from './ChannelEmailConsent';
import { PluginInlineActionControl } from './MountedPluginActionControls';
import { useMountedSessionStartReadiness } from './useMountedSessionStartReadiness';
import {
    createPluginUiPrivatePresentationHost,
    type PluginUiPresentationBrand,
    type PluginUiPrivatePresentationHostOptions,
} from './pluginUiPrivatePresentationHost';

const SAVED_SECRET_ADD_INLINE: ViewStyle = { alignSelf: 'flex-start' };

/** The picker and Connect sheet share the mounted surface's Account scope. */
function PluginUiPrivateSavedSecretChoice(input: SavedSecretChoiceListProps & Readonly<{ scope: ServerAccountScope | null }>): React.ReactElement {
    const { scope } = input;
    if (input.onConnect) {
        const onConnect = input.onConnect;
        // Adding a key is a step inside a form, not the form's lead action: one ordinary inline secondary button.
        return <View style={SAVED_SECRET_ADD_INLINE}><PluginButton testID={`${input.testIDPrefix}-open`} variant="secondary"
            title={t('connectedServicesSetup.keyTitle')}
            onPress={() => {
                void presentConnectSheet({ scope, intent: 'link', service: { kind: 'key', keyKind: 'other' },
                    current: input.selectedRef ?? undefined }).then(result => {
                    if (result.kind !== 'dismissed') onConnect(result.secretRef);
                });
            }} /></View>;
    }
    return <SavedSecretReferenceChoice scope={scope} selectedRef={input.selectedRef} onSelect={input.onSelect}
        testIDPrefix={input.testIDPrefix} connectionStringLabel={input.connectionStringLabel} />;
}

/**
 * The presentation host of a mounted plugin surface: the shared host, plus the parts only a plugin asks its host for.
 * Core sheets and pages draw with the shared host and pass such parts explicitly, so these load with the first plugin
 * surface and never with the App's first screen.
 */
export function createMountedPluginUiPresentationHost(
    brand: PluginUiPresentationBrand | undefined,
    options?: PluginUiPrivatePresentationHostOptions & Readonly<{ pageMachineId?: string | null }>,
) {
    const host = createPluginUiPrivatePresentationHost(brand, options);
    const automations = options?.automations;
    const pageActionTarget = automations?.context?.externalActionTarget;
    const pageMachineId = options?.pageMachineId ?? (pageActionTarget?.kind === 'machine' ? pageActionTarget.machineId : null);
    const actionControls = options?.actionControls;
    const lifetime = automations?.accountLifetime;
    return Object.freeze({
        ...host,
        shareSheet: SHARE_SHEET_HOST,
        ...(lifetime ? {
            artifactCovers: createNativeArtifactCoverPresenter(lifetime),
            renderChannelWake: (input: Parameters<NonNullable<PluginUiPresentationHost['renderChannelWake']>>[0]) =>
                <React.Fragment key={serverAccountScopedResourceKey(lifetime.scope, input.sourceInstanceId)}>
                    {input.email ? <ChannelEmailConsent scope={lifetime.scope} endpoint={input.email} registerEmailSave={input.registerEmailSave} /> : null}
                    <ChannelWake {...input} lifetime={lifetime} />
                </React.Fragment>,
        } : {}),
        renderSavedSecretChoiceList(input: SavedSecretChoiceListProps) {
            return <PluginUiPrivateSavedSecretChoice {...input} scope={automations?.accountLifetime?.scope ?? null} />;
        },
        useWaitingMachine(machine: PluginUiMachineTarget) {
            return useWaitingMachine(automations?.accountLifetime?.scope.serverId ?? null,
                machine === 'page' ? pageMachineId : machine);
        },
        useSessionStartReadiness(machine: HostSessionStartMachine) {
            return useMountedSessionStartReadiness(
                machine !== null && machine !== 'page' ? machine.serverId : automations?.accountLifetime?.scope.serverId ?? null,
                machine === 'page' ? pageMachineId : machine?.machineId ?? null);
        },
        useSessionStartSetupReadiness(setup: HostSessionStartSetup | null) {
            return useSessionStartSetupReadiness(automations?.isCurrent() ? lifetime ?? null : null, setup);
        },
        ...(automations ? {
            databaseWorkbench: {
                ...host.databaseWorkbench,
                readEnvironmentProjectPlacement(environment) {
                    if (!automations.isCurrent()) return undefined;
                    const state = readRegisteredStorageState();
                    const rows = state && readCurrentProjectAccountRows(state);
                    if (!rows || !areServerAccountScopesEqual(rows.scope, automations.accountLifetime?.scope)) return undefined;
                    const checkout = selectMostRecentSourceCheckout(rows.workspaceRefs, environment.projectSourceId, environment.serverId, 'machine');
                    return checkout ? { kind: 'exactTarget', serverId: checkout.serverId, machineId: checkout.machineId, directory: checkout.rootPath }
                        : undefined;
                },
                renderEnvironmentAccessObserver: input => <DeploymentWorkbenchAccessObserver {...input} scope={automations} />,
                renderEnvironmentAccessSettings: input => <DeploymentWorkbenchAccessSettings {...input} scope={automations} />,
            },
        } satisfies Pick<PluginUiPresentationHost, 'databaseWorkbench'> : {}),
        ...(actionControls ? {
            renderActionControl: ({ control, presentation, reviewedInput, size }: Parameters<NonNullable<PluginUiPresentationHost['renderActionControl']>>[0]) =>
                <PluginInlineActionControl controls={actionControls} control={control} presentation={presentation} reviewedInput={reviewedInput} size={size} />,
        } : {}),
    });
}
