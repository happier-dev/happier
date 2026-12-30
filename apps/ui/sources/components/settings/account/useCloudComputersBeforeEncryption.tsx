import * as React from 'react';
import type { ItemShareAudienceV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { readAccountEncryptionConversionTargetV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import { ManagedMachineActionOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { isManagedMachineGoneForGood } from '@happier-dev/protocol/machines/managed/homeCreationV1';

import { confirmActionReview } from '@/components/approvals/ActionConfirmationReview';
import { ACCOUNT_SETTINGS } from '@/components/settings/account/accountSettings';
import { CloudComputerFilesBeforeDelete, type CloudComputerFacts } from '@/components/settings/account/CloudComputerFilesBeforeDelete';
import { presentActionApproval } from '@/components/approvals/actionApprovalPresentation';
import { readSharePrincipalNames } from '@/components/sharing/sharePrincipalNames';
import { presentSharePrincipal, sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { joinList } from '@/utils/text/joinList';
import { Item } from '@/components/ui/lists/Item';
import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { ManagedMachineReadError, readManagedMachineCreation } from '@/components/settings/machines/managed/managedMachineCreation';
import { buildManagedMachineDeleteInput, readManagedMachineDeleteRefusal, readManagedMachineDeleteSubject, readManagedMachineWorkingSessionNames, sendAnsweredManagedMachineDelete,
} from '@/components/settings/machines/managed/managedMachineDeleteReview';
import { readPresetsAllowingCloudRuns, type CloudRunsPreset } from '@/components/settings/machines/managed/machinePresetCloudRuns';
import { retainManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { homeDomainFailureCode, homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import { captureActiveServerAccountScopeLifetime, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readManagedMachineIncludedHours } from '@/sync/ops/machines/machinePresetCollectionClient';
import { getPreferredLanguage, t } from '@/text';

type CloudComputerRow = Readonly<{ id: string; name: string; problem?: string }>;
export type CloudComputersBeforeEncryption = Readonly<{ kind: 'deleting' | 'problem'; computers: readonly CloudComputerRow[] }>;

/**
 * A Home can't look after a cloud computer for an encrypted Account, so it refuses the switch while it still has one. The switch's
 * own question names them; this deletes them with the ordinary Delete and answers when the last one is gone. That is only for as
 * long as the page is there: whoever leaves presses the switch again, so an Account never changes behind somebody's back.
 */
export function useCloudComputersBeforeEncryption(execute: FrontDoorActionExecute) {
    const [state, setState] = React.useState<CloudComputersBeforeEncryption | null>(null);
    const presented = useLayoutPresentationSignal();
    const work = React.useRef<AbortController | null>(null);
    /** The computers the last yes was for, as they were then. */
    const answers = React.useRef<ReadonlyMap<string, DeleteAnswer>>(new Map());
    /** The presets whose cloud runs the last question said would stop. */
    const cloudRunsPresets = React.useRef<readonly CloudRunsPreset[]>([]);
    React.useEffect(() => {
        const leave = () => { work.current?.abort(); };
        const unsubscribe = presented.subscribe(() => { if (!presented.get()) leave(); });
        return () => { unsubscribe(); leave(); };
    }, [presented]);

    /** The question of turning encryption on. Without computers or cloud runs, or when they can't be read, it is the Action's ordinary one. */
    const confirmSwitch = React.useCallback(async (question: Parameters<ConfirmationPresenter>[0], retainedFinishedRuns: number,
        audience?: ItemShareAudienceV1) => {
        // From here on, leaving the page also stops what the yes was for, even while the Home hasn't answered yet.
        work.current?.abort();
        work.current = new AbortController();
        answers.current = new Map();
        cloudRunsPresets.current = [];
        const lifetime = captureActiveServerAccountScopeLifetime();
        const scope = lifetime?.scope;
        const [computers, presets, access] = await Promise.all([
            readComputersToDelete(lifetime),
            scope ? readPresetsAllowingCloudRuns(scope, question.context.signal).catch(() => []) : [],
            audience && lifetime ? presentEncryptionKeepAccess(audience, lifetime, question.context.signal) : undefined,
        ]);
        if (question.context.signal?.aborted || (audience && lifetime && !lifetime.isCurrent())) return false;
        cloudRunsPresets.current = presets;
        const workingSessionNames = scope ? workingSessionsOn(scope, computers) : [];
        const confirmed = await confirmEncryptionSwitch(question, computers.map(({ machine }) => readFacts(machine)),
            presets.length > 0, workingSessionNames, retainedFinishedRuns, access);
        if (confirmed) answers.current = new Map(computers.map(({ machine, answered }) => [machine.id, answered]));
        return confirmed;
    }, []);

    /** `unknown`: there is no computer to show, so the Home's own sentence stands. */
    const clear = React.useCallback(async (): Promise<'gone' | 'stopped' | 'unknown'> => {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) return 'stopped';
        const { scope } = lifetime;
        const agreed = answers.current;
        answers.current = new Map();
        const leaving = work.current ?? new AbortController();
        work.current = leaving;
        const retired = lifetime.onRetire(() => leaving.abort());
        let changed = () => {};
        const inventory = retainManagedMachineInventory(lifetime, () => changed());
        let shown: CloudComputersBeforeEncryption | null = null;
        try {
            await inventory.refresh();
            if (leaving.signal.aborted) return 'stopped';
            const left = readOwnHomeComputers(inventory, scope);
            if (left.length === 0) return 'unknown';
            const rows = left.map(machine => ({ id: machine.id, name: readName(machine) }));
            const toDelete = left.filter(isNotOnItsWayOut)
                .map(machine => ({ machine, answered: agreed.get(machine.id) ?? readManagedMachineDeleteSubject(scope, machine) }));
            // Only one the switch's question couldn't name is asked about here.
            const unnamed = toDelete.filter(({ machine }) => !agreed.has(machine.id));
            if (unnamed.length > 0 && !await confirmCloudComputersDelete(unnamed.map(({ machine }) => readFacts(machine)),
                workingSessionsOn(scope, unnamed), scope.serverId, leaving.signal)
                || leaving.signal.aborted) return 'stopped';

            setState({ kind: 'deleting', computers: rows });
            const problems = new Map<string, string>();
            await Promise.all(toDelete.map(async ({ machine, answered }) => {
                const problem = await deleteCloudComputer(execute, machine, answered, scope, leaving.signal).catch(() => t('settingsAccount.encryptionCloudDeleteFailed'));
                if (problem) problems.set(machine.id, problem);
            }));
            while (!leaving.signal.aborted) {
                const now = inventory.getSnapshot();
                const remaining = rows.filter(({ id }) => {
                    const machine = inventory.getMachine(id);
                    if (machine?.cleanup?.disposition === 'unavailable') problems.set(id, t('managedMachines.cleanup.unknownCause'));
                    return machine ? !isManagedMachineGoneForGood(machine) : now.status !== 'ready';
                });
                if (remaining.length === 0) return 'gone';
                const readProblem = now.status === 'ready' || now.status === 'loading' ? undefined
                    : resolveActionExecutionErrorMessage({ code: now.errorCode }, t('managedMachines.detail.loadFailed'));
                const failed = remaining.flatMap(row => {
                    const problem = problems.get(row.id) ?? readProblem;
                    return problem ? [{ ...row, problem }] : [];
                });
                if (failed.length > 0) {
                    shown = { kind: 'problem', computers: failed };
                    return 'stopped';
                }
                setState({ kind: 'deleting', computers: remaining });
                // The Home says when one of them changes; leaving the page ends the wait too.
                await new Promise<void>(resolve => {
                    changed = resolve;
                    leaving.signal.addEventListener('abort', () => resolve(), { once: true });
                    if (inventory.getSnapshot() !== now || leaving.signal.aborted) resolve();
                });
            }
            return 'stopped';
        } finally {
            inventory.dispose();
            retired.dispose();
            if (work.current === leaving) {
                work.current = null;
                setState(shown);
            }
        }
    }, [execute]);

    return { state, clear, confirmSwitch, cloudRunsPresets };
}

type ConfirmationPresenter = NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>;
type DeleteAnswer = ReturnType<typeof readManagedMachineDeleteSubject>;
type Inventory = ReturnType<typeof retainManagedMachineInventory>;
type InventoryMachine = NonNullable<ReturnType<Inventory['getMachine']>>;

function readOwnHomeComputers(inventory: Inventory, scope: ActiveServerAccountScopeLifetime['scope']): readonly InventoryMachine[] {
    const read = inventory.getSnapshot();
    return read.status !== 'ready' ? [] : read.machines.filter(machine => machine.custodianAccountId === scope.accountId
        && readManagedMachineIncludedHours(machine)?.kind === 'home' && !isManagedMachineGoneForGood(machine));
}

/** One that is on its way out was already answered for. */
function isNotOnItsWayOut(machine: InventoryMachine): boolean {
    return machine.desired !== 'delete' || machine.desiredWhen !== 'now';
}

async function readComputersToDelete(lifetime: ActiveServerAccountScopeLifetime | null): Promise<readonly Readonly<{ machine: InventoryMachine; answered: DeleteAnswer }>[]> {
    if (!lifetime) return [];
    const inventory = retainManagedMachineInventory(lifetime, () => {});
    try {
        await inventory.refresh();
        return readOwnHomeComputers(inventory, lifetime.scope).filter(isNotOnItsWayOut)
            .map(machine => ({ machine, answered: readManagedMachineDeleteSubject(lifetime.scope, machine) }));
    } finally {
        inventory.dispose();
    }
}

function readFacts(machine: InventoryMachine): CloudComputerFacts {
    return { name: readName(machine), size: readManagedMachineIncludedHours(machine)?.size,
        ...(machine.enrolledMachineId ? { machineId: machine.enrolledMachineId } : {}) };
}

function workingSessionsOn(scope: ActiveServerAccountScopeLifetime['scope'], computers: readonly Readonly<{ machine: InventoryMachine }>[]): readonly string[] {
    return readManagedMachineWorkingSessionNames(scope, computers.flatMap(({ machine }) => machine.enrolledMachineId ? [machine.enrolledMachineId] : []));
}

function cloudComputerDeleteParagraphs(workingSessionNames: readonly string[]): string[] {
    return [t('settingsAccount.encryptionCloudDeleteMessage'),
        ...(workingSessionNames.length ? [t('managedMachines.dependencies.busySessions', { sessions: workingSessionNames.join(', ') })] : [])];
}

async function presentEncryptionKeepAccess(audience: ItemShareAudienceV1, lifetime: ActiveServerAccountScopeLifetime, signal?: AbortSignal) {
    const people: PrincipalRefV1[] = audience.accountIds.map(accountId => ({ kind: 'account', accountId }));
    const teams: PrincipalRefV1[] = audience.teamIds.map(teamId => ({ kind: 'team', teamId }));
    const names = await readSharePrincipalNames([...people, ...teams], lifetime.scope, signal, lifetime.isCurrent);
    const namedTeams = teams.flatMap(ref => {
        const key = sharePrincipalKey(ref);
        const name = names.get(key);
        return name ? [{ key, name: t('settingsAccount.encryptionKeepAccessTeamName', { name }) }] : [];
    });
    const unnamedTeams = teams.length - namedTeams.length;
    const groups = audience.groupIds.length;
    const entries = [
        ...people.map(ref => ({ key: sharePrincipalKey(ref), name: presentSharePrincipal({ ref, name: names.get(sharePrincipalKey(ref)) }).displayName })),
        ...namedTeams,
        ...(unnamedTeams ? [{ key: 'unnamed-teams', name: t('settingsAccount.encryptionKeepAccessTeams', { count: unnamedTeams }) }] : []),
        ...(groups ? [{ key: 'unnamed-groups', name: t('settingsAccount.encryptionKeepAccessGroups', { count: groups }) }] : []),
    ];
    const counts = [
        ...(people.length ? [t('settingsAccount.encryptionKeepAccessPeople', { count: people.length })] : []),
        ...(teams.length ? [t('settingsAccount.encryptionKeepAccessTeams', { count: teams.length })] : []),
        ...(groups ? [t('settingsAccount.encryptionKeepAccessGroups', { count: groups })] : []),
    ];
    const size = people.length + teams.length + groups;
    const showDetails = size > 5;
    const locale = getPreferredLanguage();
    const paragraph = t('settingsAccount.encryptionKeepAccess', {
        names: joinList(showDetails ? counts : entries.map(({ name }) => name), locale),
        plural: size !== 1,
    });
    return {
        paragraph: paragraph.charAt(0).toLocaleUpperCase(locale) + paragraph.slice(1),
        details: showDetails ? entries : [],
    };
}

function EncryptionKeepAccessDetails({ entries }: Readonly<{ entries: readonly { key: string; name: string }[] }>) {
    const [expanded, setExpanded] = React.useState(false);
    return <ExpandableItem
        expanded={expanded}
        onExpandedChange={setExpanded}
        header={({ headerProps }) => <Item {...headerProps} testID="settings-account-encryption-keep-access-names"
            title={t('settingsAccount.encryptionKeepAccessShowNames')} />}
    >
        {entries.map(({ key, name }) => <Item key={key} mode="info" title={name} showChevron={false} />)}
    </ExpandableItem>;
}

/** One wish, one question: it also says when scheduled cloud runs stop, and with cloud computers which ones go, which its button says too. */
export function confirmEncryptionSwitch({ actionId, input, preview, context }: Parameters<ConfirmationPresenter>[0], computers: readonly CloudComputerFacts[],
    cloudRunsStop: boolean, workingSessionNames: readonly string[], retainedFinishedRuns: number,
    access?: Awaited<ReturnType<typeof presentEncryptionKeepAccess>>): Promise<boolean> {
    const serverId = context.serverId ?? null;
    const accountScope = serverId && context.expectedAccountId ? { serverId, accountId: context.expectedAccountId } : undefined;
    const { title, summary, confirmLabel } = presentActionApproval({ actionId, actionArgs: input, preview, serverId, kind: 'confirmation', accountScope });
    const deletes = computers.length > 0;
    const retainedHistory = retainedFinishedRuns > 0
        ? t(readAccountEncryptionConversionTargetV1(input) === 'e2ee' ? 'settingsAccount.encryptionRetainedFinishedRunsPlain'
            : 'settingsAccount.encryptionRetainedFinishedRunsEncrypted', { count: retainedFinishedRuns })
        : null;
    return confirmActionReview({
        actionId, actionArgs: input, preview, summaryPlacement: 'host',
        title: title ?? t('approvals.untitled'),
        summary: [summary, access?.paragraph, retainedHistory, ...(cloudRunsStop ? [t('settingsAccount.encryptionCloudRunsStop')] : []),
            ...(deletes ? cloudComputerDeleteParagraphs(workingSessionNames) : [])].filter(Boolean).join('\n\n') || null,
        confirmLabel: deletes ? t('settingsAccount.encryptionCloudDeleteConfirm') : confirmLabel ?? t('approvals.approve'),
        irreversible: false, destructive: deletes, serverId,
        ...(deletes || access?.details.length ? { renderDetails: onHold => <>
            {access?.details.length ? <EncryptionKeepAccessDetails entries={access.details} /> : null}
            {deletes ? <CloudComputerFilesBeforeDelete serverId={serverId} computers={computers} onHold={onHold} /> : null}
        </> } : {}),
        ...(context.signal ? { signal: context.signal } : {}),
    });
}

export function confirmFirstKeyEncryptionRetry(retained: number, serverId: string | null, signal: AbortSignal): Promise<boolean> {
    return confirmEncryptionSwitch({
        actionId: 'settings.invoke',
        input: { anchor: ACCOUNT_SETTINGS.settings.encryptionMode.anchor, input: { kind: 'account_encryption_mode_convert', toMode: 'e2ee' } },
        context: { surface: 'ui', ...(serverId ? { serverId } : {}), signal },
    }, [], false, [], retained);
}

export function confirmCloudComputersDelete(computers: readonly CloudComputerFacts[], workingSessionNames: readonly string[],
    serverId: string | null, signal?: AbortSignal): Promise<boolean> {
    return confirmActionReview({
        actionId: 'settings.invoke', preview: undefined, summaryPlacement: 'host',
        actionArgs: { anchor: ACCOUNT_SETTINGS.settings.encryptionMode.anchor, input: { kind: 'account_encryption_mode_convert', toMode: 'e2ee' } },
        title: t('settingsAccount.encryptionCloudDeleteTitle'), summary: cloudComputerDeleteParagraphs(workingSessionNames).join('\n\n'),
        confirmLabel: t('settingsAccount.encryptionCloudDeleteConfirm'), irreversible: false, destructive: true, serverId,
        renderDetails: onHold => <CloudComputerFilesBeforeDelete serverId={serverId} computers={computers} onHold={onHold} />,
        ...(signal ? { signal } : {}),
    });
}

/** The rows under the switch: what has to happen first, then each cloud computer it is about. A list separates only rows it is given itself. */
export function cloudComputersBeforeEncryptionRows({ kind, computers }: CloudComputersBeforeEncryption, warningColor: string): React.ReactNode {
    const deleting = kind === 'deleting';
    return <>
        <Item
            testID={`settings-account-encryption-cloud-${kind}`}
            mode="info"
            title={t(deleting ? 'settingsAccount.encryptionCloudDeletingTitle' : 'settingsAccount.encryptionCloudProblemTitle')}
            subtitle={t(deleting ? 'settingsAccount.encryptionCloudDeletingHint' : 'settingsAccount.encryptionCloudProblemHint')}
            {...(deleting ? {} : { subtitleLeading: <StatusDot size={6} color={warningColor} /> })}
            accessibilityLiveRegion="polite"
            showChevron={false}
        />
        {computers.map(computer => (
            <Item
                key={computer.id}
                testID={`settings-account-encryption-cloud-computer:${computer.id}`}
                mode="info"
                title={computer.name}
                subtitle={computer.problem ?? t('managedMachines.cleanup.running')}
                loading={computer.problem === undefined}
                showChevron={false}
            />
        ))}
    </>;
}

function readName(machine: Readonly<{ launch?: Readonly<{ name: string }> }>): string {
    return machine.launch?.name ?? t('common.machine');
}

/** Answers with why this one wasn't deleted; nothing when its Delete was taken. */
async function deleteCloudComputer(execute: FrontDoorActionExecute, machine: Parameters<typeof buildManagedMachineDeleteInput>[0],
    answered: ReturnType<typeof readManagedMachineDeleteSubject>, scope: Parameters<typeof readManagedMachineDeleteSubject>[0], signal: AbortSignal): Promise<string | undefined> {
    const context = { surface: 'ui' as const, serverId: scope.serverId, expectedAccountId: scope.accountId, signal };
    const sent = await sendAnsweredManagedMachineDelete({ scope, answered, machine,
        read: () => readManagedMachineCreation(execute, { homeId: machine.homeId, managedId: machine.id }, context).catch(error => {
            if (error instanceof ManagedMachineReadError) return null;
            throw error;
        }),
        send: async (row, actionRequestId) => {
            const value = await execute.confirmed('machines.managed.delete', buildManagedMachineDeleteInput(row), { ...context, actionRequestId, reviewedManagedMachine: row });
            return { value, refusal: value.ok ? readManagedMachineDeleteRefusal(value.result) : homeDomainFailureCode(homeDomainFailureFromActionFailure(value)) };
        } });
    if (sent.kind === 'gone') return undefined;
    // Somebody started work on it after the question, so the person is asked about it again.
    if (sent.kind === 'asks') return t('settingsAccount.encryptionCloudDeleteChanged');
    if (!sent.value.ok) return resolveActionExecutionErrorMessage(sent.value, t('settingsAccount.encryptionCloudDeleteFailed'));
    const result = ManagedMachineActionOutputSchemasV1['machines.managed.delete'].safeParse(sent.value.result);
    return result.success && result.data.kind === 'refused' ? t('settingsAccount.encryptionCloudDeleteFailed') : undefined;
}
