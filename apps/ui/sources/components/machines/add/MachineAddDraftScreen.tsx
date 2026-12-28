import * as React from 'react';
import { Platform } from 'react-native';
import { useNavigation } from 'expo-router';
import { usePreventRemove } from 'expo-router/build/react-navigation/native/index';
import { useDetailsTabNavigationKey } from '@/components/appShell/panes/details/workspace/detailsTabLifetime';
import { useDestinationInstanceKey } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useNewSessionPickerReturnHost } from '@/components/sessions/new/navigation/newSessionEntry';
import { buildNewSessionPickerSubflowHref, completeNewSessionPickerReturn, hasNewSessionPickerContinuation, pickNewSessionRouteParams, setNewSessionPickerReturnParams } from '@/components/sessions/new/navigation/setNewSessionPickerReturnParams';

import { useIsFocused, useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { useNewSessionEntryRouter as useRouter } from '@/components/sessions/new/navigation/newSessionEntry';
import { MACHINES_ADD_SETTINGS } from '@/components/settings/machines/machinesAddSettings';
import { MACHINES_COLLECTION_ROOT, buildMachineAddHref, type MachineAddRoutePath } from '@/components/settings/machines/collection/machineCollectionModel';
import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemList } from '@/components/ui/lists/ItemList';
import { openSessionAuthoringAction } from '@/sync/ops/actions/sessionAuthoringActions';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { resolveHomeDisplayName } from '@/components/settings/server/homeDisplayName';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { MachineAddFormWithFlow, machineAddWayTitle, useMachineAddPushesWays } from './MachineAddForm';
import { MachineAddFlowPage } from './MachineAddFlowPage';
import { MachineDataDisclosureSection } from './MachineDataDisclosureSection';
import type { MachineAddPageLead } from './MachineAddPanes';
import { machineAddLeadsWithCreate, readMachineAddRoutePath } from './machineAddPaths';
import { readMachineAddDevice } from './useMachineAddPaths';
import { useMachineAddFlow, useMachineAddFlowServerId } from './useMachineAddFlow';
import { readMachineAddFlowDraft, updateMachineAddFlowDraft } from './machineAddFlowStore';
import { useManagedMachineCreationPreference } from '@/components/settings/machines/managed/useManagedMachineAccountSettings';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import type { ManagedMachineUse } from '@/components/sessions/new/components/machineSelection/managedMachineSelection';
import { completeMachineAddWatch } from './machineAddTaskLifetime';

/**
 * Settings → Machines → the machine being added: the collection's draft, titled "Add a machine" (the typed host names
 * the draft row, never the page; a phone's pushed way takes that way's name). Wide, it hosts the Connect a machine flow
 * (lab machine-pick-1204 n-1…n-3, `MachineAddFlowPage`); on a phone it lists the ways and pushes the chosen one
 * (58d §D2, `MachineAddForm`). A machine that joins replaces the draft; Discard stops watching (a machine that joins
 * later still shows up in the list).
 */
/**
 * While `enabled` on native, the stack's own Back runs `onReturn` once instead of popping; later removals pass. A
 * return this screen started itself (`returningRef`) passes too, so it keeps the machine it carries.
 */
export function useNativeBackReturnsToComposer(enabled: boolean, returningRef: Readonly<{ current: boolean }>, onReturn: () => void): void {
    const [returned, setReturned] = React.useState(false);
    // A view in a workspace tab is outside the native stack and has no removal to prevent; neither changes while mounted.
    const hosted = useDetailsTabNavigationKey(useDestinationInstanceKey() ?? '') !== '';
    if (Platform.OS === 'web' || hosted) return;
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const letRemovalsPass = usePreventRemove(enabled && !returned, ({ repeat }) => {
        setReturned(true);
        if (returningRef.current) { repeat(); return; }
        letRemovalsPass();
        onReturn();
    });
}

/**
 * A docked composer is no route in the nested settings stack this flow is pushed in: popping inside that stack lands
 * on Settings › Machines. So Back hands the (unchanged) draft back to the host and leaves the whole nested stack
 * through its parent, to the screen the composer is docked on, as the web's history does.
 */
export function leaveToDockedComposer(input: Readonly<{
    applyToHost: () => void;
    navigation: Readonly<{ getParent?(): { canGoBack?(): boolean; goBack?(): void } | undefined }>;
    back: () => void;
}>): void {
    input.applyToHost();
    const parent = input.navigation.getParent?.();
    if (parent?.canGoBack?.()) parent.goBack?.();
    else input.back();
}

export const MachineAddDraftScreen = React.memo(function MachineAddDraftScreen() {
    const router = useRouter();
    const navigation = useNavigation();
    const returnToHost = useNewSessionPickerReturnHost();
    const params = useLocalSearchParams<{ path?: string | string[]; intent?: string | string[]; serverId?: string | string[]; draftId?: string; newSessionHostDraftId?: string }>();
    const routePath = readMachineAddRoutePath(params.path);
    const requestedServerId = Array.isArray(params.serverId) ? params.serverId[0] : params.serverId;
    const returning = hasNewSessionPickerContinuation(params);
    const focused = useIsFocused();
    const returningRef = React.useRef(false);
    const returnToComposer = React.useCallback((machine?: Readonly<{ machineId: string; serverId: string }>) => {
        returningRef.current = true;
        if (machine) completeMachineAddWatch();
        completeNewSessionPickerReturn({ navigation, router, returnToHost,
            currentParams: pickNewSessionRouteParams(params),
            ...(machine ? { managedMachineSelection: null } : {}),
            routeParams: machine ? { machineId: machine.machineId, spawnServerId: machine.serverId,
                machinePoolId: undefined, directory: undefined, path: undefined } : {},
        });
    }, [navigation, router, returnToHost, params]);
    // Create addresses its own Home; an existing connection task keeps its admitted Home.
    const connectionServerId = useMachineAddFlowServerId(requestedServerId);
    const serverId = routePath === 'create' && requestedServerId ? requestedServerId : connectionServerId;
    const separateCreateHome = routePath === 'create' && !areServerProfileIdentifiersEquivalent(serverId, connectionServerId);
    const homeName = resolveHomeDisplayName(getServerProfileById(serverId));
    // One read of the Account's opt-out serves the header's promise and the form's Create one.
    const accountScope = useServerCredentialAccountScopeBinding(serverId);
    const { settings: creationEnabled, error: creationSettingsError } = useManagedMachineCreationPreference(accountScope.binding, accountScope.resolution);
    const canCreate = creationEnabled === true;
    // `?path=create` (Home's Machines widget, "Create one in the cloud") opens Create one, as its tab would. Without
    // a path, a phone or a browser opens on it too (58d §D2), unless this draft already has a way: it keeps its own.
    const pathParam = Array.isArray(params.path) ? params.path[0] : params.path;
    const intent = Array.isArray(params.intent) ? params.intent[0] : params.intent;
    const initialPath = routePath === 'create' ? undefined : routePath;
    // A phone's pushed way is titled by it; Back (the settings registry's parent) returns to the ways.
    const pushesWays = useMachineAddPushesWays();
    const pushedWay = pushesWays ? routePath : undefined;
    const initialCreating = pathParam === 'create' ? true
        : pathParam || intent === 'connect' || !machineAddLeadsWithCreate(readMachineAddDevice()) || readMachineAddFlowDraft().path !== null ? false
        : creationEnabled === null && !creationSettingsError && (accountScope.resolution.kind === 'resolving' || accountScope.resolution.kind === 'bound') ? null
        : canCreate;
    const flow = useMachineAddFlow({ serverId: connectionServerId, initialPath, initialCreating,
        connectionPathVisible: !separateCreateHome && (!pushesWays || Boolean(routePath)),
        startedFrom: returning ? 'picker' : 'machines' });
    const navigate = React.useCallback((href: unknown, tag: string, replace: boolean) => {
        if (replace) {
            const result = runGuardedNavigation(() => router.replace(href as never));
            if (result !== true) fireAndForget(result, { tag });
        } else {
            router.push(href as never);
        }
    }, [router]);
    // A phone pushes the chosen way as its own page; that page's `path` says which (58d §D2 phone push).
    const openWay = React.useCallback((way: MachineAddRoutePath) => navigate(returning
        ? buildNewSessionPickerSubflowHref('/settings/machines/add', params, { path: way })
        : buildMachineAddHref({ path: way, serverId: requestedServerId }), 'MachineAddDraftScreen.openWay', false), [navigate, returning, params, requestedServerId]);
    const leave = React.useCallback(() => {
        if (returning) returnToComposer();
        else navigate(MACHINES_COLLECTION_ROOT, 'MachineAddDraftScreen.leave', true);
    }, [navigate, returning, returnToComposer]);
    const creationScope = accountScope.binding?.scope;
    const discard = React.useCallback(async () => {
        if (separateCreateHome) {
            // This route must not discard the connection draft for another Home.
            updateMachineAddFlowDraft(current => areServerAccountScopesEqual(current.createController?.scope, creationScope)
                ? { ...current, createController: undefined } : current);
            leave();
        } else if (await flow.discard()) {
            leave();
        }
    }, [creationScope, flow.discard, leave, separateCreateHome]);
    // Native: the stack's own Back (header, swipe) would pop to the settings page this flow was pushed over. Opened
    // from a composer, Back returns to that composer as Leave does; the return's own removal passes through. A
    // pushed way keeps its Back to the ways, and the web's history already returns to the composer.
    const dockedHostDraft = typeof params.newSessionHostDraftId === 'string' && params.newSessionHostDraftId.length > 0;
    const nativeBackReturn = React.useCallback(() => {
        if (!dockedHostDraft) { returnToComposer(); return; }
        leaveToDockedComposer({
            applyToHost: () => { setNewSessionPickerReturnParams({ navigation, router, returnToHost,
                currentParams: pickNewSessionRouteParams(params), routeParams: {} }); },
            navigation,
            back: () => { router.back(); },
        });
    }, [dockedHostDraft, navigation, params, returnToComposer, returnToHost, router]);
    useNativeBackReturnsToComposer(returning && !pushedWay, returningRef, nativeBackReturn);
    const startSession = React.useCallback(async (machine: Readonly<{ machineId: string; serverId: string }>) => {
        if (returning) { returnToComposer(machine); return; }
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) return;
        await openSessionAuthoringAction({
            seed: { placement: { kind: 'exactTarget', serverId: machine.serverId, machineId: machine.machineId } },
        }, lifetime);
    }, [returning, returnToComposer]);
    const useCreatedMachine = React.useCallback<ManagedMachineUse>((draft, options) => {
        returningRef.current = true;
        completeNewSessionPickerReturn({ navigation, router, currentParams: params, returnToHost,
            routeParams: { machineId: undefined, machinePoolId: undefined, spawnServerId: serverId },
            managedMachineSelection: draft, managedMachineUseOptions: options });
    }, [navigation, router, params, returnToHost, serverId]);

    // A pushed way's pane decides its lead; this header shows it under the way's name, before the Home it joins.
    const [wayLead, setWayLead] = React.useState<string | null>(null);
    const pageLead = React.useMemo<MachineAddPageLead>(() => ({ publish: setWayLead }), []);
    const onArrived = returning && focused && !separateCreateHome ? returnToComposer : undefined;

    return (
        <ItemList keyboardShouldPersistTaps="handled">
            <PageHeader
                testID="settings.machines.draft.header"
                title={pushedWay ? machineAddWayTitle(pushedWay) : t('settingsOverview.addMachineTitle')}
                description={pushedWay ? wayLead ?? undefined : canCreate ? t('managedMachines.add.pageDescription') : t('addFlows.addMachineDescription')}
                meta={[{ key: 'home', icon: 'house', text: homeName ? t('addFlows.machineJoinsHome', { home: homeName }) : t('managedMachines.add.joinsThisHome') }]}
                actions={(
                    <>
                        <RoundButton
                            testID="settings.machines.draft.discard"
                            display="inverted"
                            title={t('addFlows.discard')}
                            disabled={flow.approval.approvalPending}
                            onPress={discard}
                        />
                    </>
                )}
            />
            <SettingAnchor setting={MACHINES_ADD_SETTINGS.settings.setupNewMachineAction}>
                {pushesWays ? (
                    <MachineAddFormWithFlow
                        flow={flow}
                        layout="page"
                        testID="settings.machines.draft.form"
                        initialPath={initialPath}
                        canCreate={canCreate}
                        creationServerId={serverId}
                        accountBinding={accountScope.binding}
                        openedWay={routePath}
                        pageLead={pageLead}
                        onOpenWay={openWay}
                        onClose={discard}
                        onStartSession={startSession}
                        onArrived={onArrived}
                        onUseManagedMachine={returning ? useCreatedMachine : undefined}
                    />
                ) : (
                    <MachineAddFlowPage
                        testID="settings.machines.draft.form"
                        flow={flow}
                        purpose={returning ? 'session' : 'machine'}
                        canCreate={canCreate}
                        creationServerId={serverId}
                        openCreate={routePath === 'create'}
                        startOnWay={routePath !== undefined && routePath !== 'create'}
                        onUseMachine={startSession}
                        onArrived={onArrived}
                        onUseManagedMachine={returning ? useCreatedMachine : undefined}
                    />
                )}
            </SettingAnchor>
            {/* What leaves the machine stays beneath the ways (lab dConnect #2); a phone's ways list draws its own. */}
            {pushesWays ? null : <MachineDataDisclosureSection testID="settings.machines.draft.form.disclosure" binding={accountScope.binding} />}
        </ItemList>
    );
});
