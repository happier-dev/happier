import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ComputerAccessV1, ComputerSelectedTargetResponseV1 } from '@happier-dev/protocol/computer/v1';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import type { CustomModalChromeConfig, CustomModalInjectedProps, ModalCommandBridgeProps } from '@/modal/types';
import {
    type ComputerActionExecute,
    type ComputerScope,
} from '@/sync/domains/computer/computerControlClient';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { isActionApprovalRequiredInState, isActionApprovalSavedAsRequiredInState } from '@/sync/domains/settings/actionsSettings';
import { useStorage } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useSessionViewerSourceAccountLifetime } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import {
    ComputerTargetPicker,
    type ComputerTargetEntry,
} from './ComputerTargetPicker';
import { useComputerTargetPicker, type ComputerTargetPickerInput } from './useComputerTargetPicker';
import { useComputerDriverRepair } from './useComputerDriverRepair';
import { resolveComputerOwnDesktopOnly } from '@/sync/domains/computer/actions/machineRpc';

const stylesheet = StyleSheet.create((theme) => ({
    machine: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s4,
        borderRadius: 999,
        backgroundColor: theme.colors.surface.inset,
    },
    machineText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.primary,
    },
}));

/** The machine the request names, as identity (not a switch: the Session's request fixes the machine). */
function MachineIdentity(props: Readonly<{ name: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    return (
        <View style={stylesheet.machine} accessibilityLabel={props.name} testID="computer-target-picker-machine">
            <Icon name="laptop" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
            <Text style={stylesheet.machineText} numberOfLines={1}>{props.name}</Text>
        </View>
    );
}

/** The picker's card: the act as title, the promise as subtitle, the machine as identity. */
export function computerTargetPickerChrome(params: Readonly<{ agentName: string; agentless?: boolean; machineName: string; purpose?: string | null }>): CustomModalChromeConfig {
    // A Machine's own Computer page has no Session agent: it speaks of agents, never a stand-in name mid-sentence.
    const promise = params.agentless ? t('computerUse.picker.descriptionMachine') : t('computerUse.picker.description', { agent: params.agentName });
    return {
        kind: 'card',
        testID: 'computer-target-picker-modal',
        title: params.agentless ? t('computerUse.picker.titleMachine') : t('computerUse.picker.title', { agent: params.agentName }),
        // For which Session (and where), then the promise (lab TP).
        subtitle: params.purpose ? `${params.purpose} ${promise}` : promise,
        // The purpose quotes the Session's title, which can be a whole prompt: two lines at most, as in the lab.
        // The access row below restates what the agent can do, so a long title clipping the promise loses nothing.
        subtitleLines: 2,
        actions: <MachineIdentity name={params.machineName} />,
        dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.9, size: 'md' },
        // A phone gets the lab's bottom sheet, in thumb reach.
        phonePresentation: 'sheet',
    };
}

export type PickerModalProps = CustomModalInjectedProps & Pick<ComputerTargetPickerInput, 'preferredTargetKind' | 'currentProvider'> & Readonly<{
    scope: ComputerScope;
    accountLifetime?: ServerAccountScopeLifetime | null;
    agentName: string;
    agentless?: boolean;
    machineName: string;
    currentTargetKey: string | null;
    access?: ComputerAccessV1;
    maxAccess?: ComputerAccessV1;
    /** The agent's suggestion while approving its `computer.target.select` (W15 `requestedTarget`). */
    requestedTarget?: string | null;
    /**
     * Approval mode: the pick goes back through `approval.request.decide.narrowedInput`.
     * instead of being shared directly; approving is what shares it, with the agent's provenance.
     */
    onChosen?: (entry: ComputerTargetEntry, access: ComputerAccessV1) => void;
    /** The request cannot be served here (another machine than the Session's): show why, list nothing. */
    refusalCode?: string;
    execute?: ComputerActionExecute;
    onSelected: (selection: ComputerSelectedTargetResponseV1) => void;
    /** `switcher`: anchored to the viewer's source switch, where a row is the action. */
    density?: 'form' | 'switcher';
}>;

let frontDoorExecute: ComputerActionExecute | null = null;
const COMPUTER_ACTION_APPROVAL_SCOPE: StorageSubscriptionScope = Object.freeze({
    settings: Object.freeze(['actionsSettingsV1']),
});
// Sharing with a Session's agent is the person's yes: only a saved Ask still asks for each step.
const selectComputerCaptureAskSaved = (current: StorageState) =>
    isActionApprovalSavedAsRequiredInState(current, 'computer.capture', { surface: 'agent' });
const selectComputerInputAskSaved = (current: StorageState) =>
    isActionApprovalSavedAsRequiredInState(current, 'computer.input', { surface: 'agent' });
const selectComputerCaptureApprovalRequired = (current: StorageState) =>
    isActionApprovalRequiredInState(current, 'computer.capture', { surface: 'agent' });
const selectComputerInputApprovalRequired = (current: StorageState) =>
    isActionApprovalRequiredInState(current, 'computer.input', { surface: 'agent' });

/** The picker's data leaf: the machine's own list, the share, and the permission pane, all through W7's owner. */
export function ComputerTargetPickerModal(props: PickerModalProps): React.ReactElement {
    const borrowedLifetime = useSessionViewerSourceAccountLifetime();
    const accountLifetime = props.accountLifetime === undefined
        ? borrowedLifetime ?? (props.execute ? undefined : null) : props.accountLifetime;
    const execute = props.execute ?? (frontDoorExecute ??= createFrontDoorActionExecute());
    const picker = useComputerTargetPicker({ ...props, execute, accountLifetime });
    // The same fact that routes a shared Use person to their personal desktop words the list as theirs.
    const ownDesktop = React.useMemo(() => resolveComputerOwnDesktopOnly({ machineId: props.scope.machineId, serverId: props.scope.serverId }),
        [props.scope.machineId, props.scope.serverId]);
    const driverRepair = useComputerDriverRepair(props.scope, accountLifetime, picker.retry, picker.recovery);
    // The person's own Ask-first preferences for the agent (the existing Actions approval owner).
    const inSession = Boolean(props.scope.sessionId);
    const asksBeforeScreenshots = useStorage(inSession ? selectComputerCaptureAskSaved : selectComputerCaptureApprovalRequired, COMPUTER_ACTION_APPROVAL_SCOPE);
    const asksBeforeInput = useStorage(inSession ? selectComputerInputAskSaved : selectComputerInputApprovalRequired, COMPUTER_ACTION_APPROVAL_SCOPE);
    const policy = React.useMemo(() => ({ asksBeforeScreenshots, asksBeforeInput }), [asksBeforeInput, asksBeforeScreenshots]);
    const router = useRouter();
    const compact = useDeviceType() === 'phone';
    const changePolicy = React.useCallback(() => {
        props.onClose();
        router.push('/settings/actions');
    }, [props, router]);
    return (
        <ComputerTargetPicker
            machineName={props.machineName}
            state={picker.state}
            selectedKey={picker.selectedKey}
            onSelect={picker.setSelectedKey}
            access={picker.access}
            maxAccess={props.maxAccess}
            onAccessChange={picker.setAccess}
            sharing={picker.sharing}
            noticeCode={picker.noticeCode}
            noticeFailure={picker.noticeFailure}
            canStopSharing={props.currentTargetKey !== null}
            onShare={picker.share}
            onStopSharing={picker.stopSharing}
            onCancel={props.onClose}
            onRetry={picker.retry}
            onRepairDriver={driverRepair.repair}
            repairingDriver={driverRepair.repairing}
            onOpenSettings={picker.requestSettings}
            openSettings={picker.openSettings}
            openSettingsFailure={picker.openSettingsFailure}
            agentName={props.agentName}
            agentless={props.agentless}
            policy={policy}
            onChangePolicy={changePolicy}
            compact={compact}
            suggestedKey={picker.suggestedKey}
            preferredTargetKind={props.preferredTargetKind}
            density={props.density}
            currentKey={props.currentTargetKey}
            ownDesktop={ownDesktop}
        />
    );
}

export type ComputerTargetPickerRequest = Pick<ComputerTargetPickerInput, 'preferredTargetKind' | 'currentProvider'> & Readonly<{
    scope: ComputerScope;
    accountLifetime?: ServerAccountScopeLifetime | null;
    commandBridge?: React.ComponentType<ModalCommandBridgeProps>;
    agentName: string;
    /** No agent to name: a Machine's own Computer page, or a Session whose agent does not resolve. */
    agentless?: boolean;
    machineName: string;
    /** "For “<session>” in <project>." */
    purpose?: string | null;
    currentTargetKey?: string | null;
    access?: ComputerAccessV1;
    maxAccess?: ComputerAccessV1;
    refusalCode?: string;
    requestedTarget?: string | null;
    onChosen?: (entry: ComputerTargetEntry, access: ComputerAccessV1) => void;
    /** The requester's executor (a scoped or staged host); the front door's otherwise. */
    execute?: ComputerActionExecute;
    onSelected: (selection: ComputerSelectedTargetResponseV1) => void;
}>;

/** The picker leaf's props for a request (the modal and the anchored presentation draw the same leaf). */
export function computerTargetPickerProps(params: ComputerTargetPickerRequest): Omit<PickerModalProps, keyof CustomModalInjectedProps> {
    return {
        scope: params.scope,
        accountLifetime: params.accountLifetime,
        agentName: params.agentName,
        ...(params.agentless ? { agentless: true } : {}),
        machineName: params.machineName,
        currentTargetKey: params.currentTargetKey ?? null,
        currentProvider: params.currentProvider,
        access: params.access,
        maxAccess: params.maxAccess,
        preferredTargetKind: params.preferredTargetKind,
        ...(params.refusalCode ? { refusalCode: params.refusalCode } : {}),
        ...(params.requestedTarget ? { requestedTarget: params.requestedTarget } : {}),
        ...(params.onChosen ? { onChosen: params.onChosen } : {}),
        ...(params.execute ? { execute: params.execute } : {}),
        onSelected: params.onSelected,
    };
}

/**
 * Open the one target picker (lab `computer` TP): from the first consent, from an agent's
 * `target_selection_required` result, or from the viewer's Change window.
 */
export function showComputerTargetPicker(params: ComputerTargetPickerRequest): void {
    Modal.show({
        commandBridge: params.commandBridge,
        component: ComputerTargetPickerModal,
        props: computerTargetPickerProps(params),
        chrome: computerTargetPickerChrome({ agentName: params.agentName, agentless: params.agentless, machineName: params.machineName, purpose: params.purpose }),
        closeOnBackdrop: true,
    });
}
