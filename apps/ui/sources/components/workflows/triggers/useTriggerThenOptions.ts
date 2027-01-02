import * as React from 'react';
import {
    CHANNELS_PLUGIN_ID, CONVERSATION_MANAGEMENT_ACTION_IDS_V1, ConversationConnectionListResultV1Schema,
} from '@happier-dev/channels-protocol/v1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { readPublicWorkflowRef } from './accountTriggerRows';
import type { AttachedTriggerPage } from './useWorkflowTriggerSets';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { isKeepGoingTriggerTargetV1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';

import {
    listBuiltinWorkflowReferenceOptions,
    useWorkflowLibraryReferenceOptions,
    useWorkflowReferenceTitleRead,
} from '@/components/workflows/presentation/workflowReferenceOptions';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useSelectableMachineIds } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveUiAccountActionFallbackMachineId } from '@/sync/ops/actions/accountActionDeps';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { isNoOwnComputerReachable } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { useNotificationChannelCatalog } from '@/sync/store/useNotificationChannelCatalog';
import { t } from '@/text';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
export { useWorkflowReferenceDefinition as useTriggerWorkflowDefinition } from '@/components/workflows/presentation/useWorkflowReferenceDefinition';

import { NOTIFY_ME_ACTION_ID, readTriggerThen, type NotificationSendTo } from './sessionTriggerForm';
import type { TriggerWorkflowOption } from './TriggerPopover';

/**
 * The workflows a trigger's **Run a workflow** can name (07 S16b: Built-in first, then your
 * library), from the existing reference owners: the built-in catalog the Run-a-workflow step lists
 * and the Account's definition list. Rows read a workflow's name through the same resolver.
 */
export function useTriggerThenOptions(options?: Readonly<{ libraryEnabled?: boolean; titlesEnabled?: boolean; accountLifetime?: ServerAccountScopeLifetime | null;
    sets?: readonly WorkflowTriggerSetV1[]; attachedPage?: AttachedTriggerPage }>): Readonly<{
    workflowOptions: readonly TriggerWorkflowOption[];
    resolveWorkflowTitle: (ref: string) => string | null;
    /** A named workflow whose header is still being read: its row holds the title slot. */
    isWorkflowTitlePending: (ref: string) => boolean;
}> {
    const libraryEnabled = options?.libraryEnabled ?? true;
    const libraryOptions = useWorkflowLibraryReferenceOptions({ enabled: libraryEnabled,
        ...(options?.accountLifetime === undefined ? {} : { accountLifetime: options.accountLifetime }) });
    const references = React.useMemo(() => [
        ...(options?.sets ?? []).flatMap(set => {
            if (!set.target) return [];
            const then = readTriggerThen(set.target);
            return then.kind === 'runWorkflow' && then.ref !== null ? [then.ref] : [];
        }),
        ...(options?.attachedPage?.attached ?? []).flatMap(row => {
            const ref = readPublicWorkflowRef(row.workflowDefinitionId);
            return ref ? [ref] : [];
        }),
    ], [options?.sets, options?.attachedPage]);
    const titlesEnabled = libraryEnabled || (references.length > 0 && (options?.titlesEnabled ?? true));
    const { title: resolveWorkflowTitle, isPending: isWorkflowTitlePending } = useWorkflowReferenceTitleRead(references, titlesEnabled, options?.accountLifetime);
    const workflowOptions = React.useMemo((): readonly TriggerWorkflowOption[] => [
        ...(libraryEnabled ? listBuiltinWorkflowReferenceOptions() : [])
            .filter((option) => !isKeepGoingTriggerTargetV1({ kind: 'workflow', ref: option.ref }))
            .map((option) => ({ ref: option.ref, title: option.title, ...(option.origin === undefined ? {} : { origin: option.origin }) })),
        ...libraryOptions,
    ], [libraryEnabled, libraryOptions]);
    return { workflowOptions, resolveWorkflowTitle, isWorkflowTitlePending };
}

export type SendToOption = Readonly<{
    value: string;
    label: string;
    unavailableReason?: string;
    accountName?: string;
    ownerName?: string;
}>;
type NotifyMeChannelRead =
    | Readonly<{ kind: 'ready'; options: readonly SendToOption[] }>
    | Readonly<{ kind: 'failed'; error: unknown }>;

/**
 * Notify me's **Send to** choices (F2): the Notify me Action's own `channels` options source,
 * resolved through the Action front door only while the row is shown. A computer answers it, as the
 * channels plugins add live there. With every computer off, the Account's own channels stay choosable,
 * and the read runs again as soon as one of the Account's own computers is back.
 */
export function useNotifyMeChannelOptions(
    enabled: boolean,
    explicitLifetime?: ServerAccountScopeLifetime | null,
    selected?: NotificationSendTo | null,
) {
    const addressedLifetime = useWorkflowAccountLifetime(explicitLifetime);
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const accountLifetime = addressedLifetime === undefined ? activeLifetime : addressedLifetime;
    const [attempt, setAttempt] = React.useState(0);
    const [read, setRead] = React.useState<Readonly<{
        accountLifetime: typeof accountLifetime;
        attempt: number;
        result: NotifyMeChannelRead;
    }> | null>(null);
    const retry = React.useCallback(() => setAttempt(current => current + 1), []);
    React.useEffect(() => {
        if (!enabled) {
            setRead(null);
            return;
        }
        const controller = new AbortController();
        const outputSchema = getActionSpec('action.options.resolve').outputSchema;
        void callWorkflowAction({
            ...(addressedLifetime === undefined ? {} : { accountLifetime: addressedLifetime }),
            actionId: 'action.options.resolve',
            input: { actionId: NOTIFY_ME_ACTION_ID, fieldPath: 'channels' },
            parseResult: (value) => {
                const parsed = outputSchema?.safeParse(value);
                const resolved: unknown = parsed?.success ? parsed.data : null;
                return resolved !== null && typeof resolved === 'object' && 'options' in resolved && Array.isArray(resolved.options)
                    ? resolved.options
                        .filter((option): option is { value: string; label: string } => (
                            typeof option === 'object' && option !== null
                            && typeof option.value === 'string' && typeof option.label === 'string'))
                        .map((option) => ({ value: option.value, label: option.label }))
                    : [];
            },
            signal: controller.signal,
        }).then(
            options => {
                if (!controller.signal.aborted) setRead({ accountLifetime, attempt, result: { kind: 'ready', options } });
            },
            (error: unknown) => {
                if (!controller.signal.aborted) setRead({ accountLifetime, attempt, result: { kind: 'failed', error } });
            },
        );
        return () => controller.abort();
    }, [accountLifetime, addressedLifetime, attempt, enabled]);
    const answer = enabled && read !== null && read.accountLifetime === accountLifetime ? read : null;
    const allOff = answer?.result.kind === 'failed' && answer.result.error instanceof WorkflowActionError
        && isNoOwnComputerReachable(answer.result.error.rawDetails);
    // The offline choices stay on screen while the computer that came back is still answering.
    const settled = answer !== null && (allOff || answer.attempt === attempt) ? answer.result : null;
    // Presence wakes this row; the Action's own placement says which computer would answer, so the two never disagree.
    const offlineLifetime = allOff ? accountLifetime : null;
    useSelectableMachineIds(offlineLifetime?.scope.serverId ?? '', offlineLifetime);
    const returnedMachineId = offlineLifetime ? resolveUiAccountActionFallbackMachineId(offlineLifetime.scope) : null;
    React.useEffect(() => {
        if (returnedMachineId !== null) retry();
    }, [retry, returnedMachineId]);
    const catalog = useNotificationChannelCatalog(allOff ? accountLifetime?.scope ?? null : null);
    const connectionId = selected?.destination?.connectionId;
    const channelId = selected?.channelId;
    const selectedChannelAvailable = settled?.kind === 'ready'
        && settled.options.some(option => option.value === channelId);
    const [sender, setSender] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime;
        connectionId: string;
        channelId: string;
        names: Pick<SendToOption, 'accountName' | 'ownerName'>;
    }> | null>(null);
    React.useEffect(() => {
        setSender(null);
        if (!selectedChannelAvailable || !connectionId || !channelId || !accountLifetime) return;
        const machineId = resolveUiAccountActionFallbackMachineId(accountLifetime.scope);
        if (!machineId) return;
        const controller = new AbortController();
        void callWorkflowAction({
            actionId: ACTION_INVOKE_ACTION_ID_V1,
            input: {
                action: { pluginId: CHANNELS_PLUGIN_ID, localId: CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionList },
                input: { connectionId },
            },
            context: { surface: 'ui', authority: 'present_user', externalActionTarget: { kind: 'machine', machineId },
                requiredContributedActionDangerLevel: 'safe' },
            accountLifetime,
            signal: controller.signal,
            parseResult: value => ConversationConnectionListResultV1Schema.parse(value).connections
                .find(connection => connection.connectionId === connectionId),
        }).then(connection => {
            if (controller.signal.aborted || !connection) return;
            const { accountName, ownerName } = connection;
            setSender({ lifetime: accountLifetime, connectionId, channelId, names: {
                ...(accountName === undefined ? {} : { accountName }),
                ...(ownerName === undefined ? {} : { ownerName }),
            } });
        }, () => {
            // Sender names are optional when the connection cannot be read.
        });
        return () => controller.abort();
    }, [accountLifetime, channelId, connectionId, selectedChannelAvailable]);
    const result = React.useMemo((): NotifyMeChannelRead | null => {
        if (settled?.kind === 'ready' && sender?.lifetime === accountLifetime
            && sender.channelId === channelId && sender.connectionId === connectionId) {
            return { kind: 'ready', options: settled.options.map(option => option.value === channelId
                ? { ...option, ...sender.names } : option) };
        }
        if (!allOff || catalog.status === 'unavailable') return settled;
        if (catalog.status === 'loading') return null;
        return { kind: 'ready', options: [
            ...catalog.channels.filter(channel => channel.enabled).map(channel => ({ value: channel.id,
                label: channel.kind === 'expo_push' ? t('settingsNotifications.push.title') : channel.id })),
            { value: 'needs-computer', label: t('workflows.triggers.then.sendToNeedsComputer'),
                unavailableReason: t('workflows.triggers.then.sendToNeedsComputerReason') },
        ] };
    }, [accountLifetime, allOff, catalog, channelId, connectionId, sender, settled]);
    return { result, retry };
}
