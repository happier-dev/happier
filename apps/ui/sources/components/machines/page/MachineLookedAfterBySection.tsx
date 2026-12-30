import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { DeploymentEnvironmentRefV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentRefV1';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HEALTH_CHECK_EVENT_REFS_V1, HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { parseWorkflowDefinitionRefV1, resolveBuiltinWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { normalizeWorkflowIngress } from '@happier-dev/protocol/workflows/workflowValidationV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useMachineDeploymentRoleCensus, useMachineServiceEnvironments, useMachineServiceSourceNames } from '@/components/machines/services/useMachineServiceEnvironments';
import { useMachineServicesList } from '@/components/machines/services/useMachineServicesList';
import { machineServiceDisplayName } from '@/components/machines/services/machineServicesPresentation';
import { MachineRepairRow } from '@/components/machines/repair/MachineRepairRow';
import { MachineWatchOffNotice } from '@/components/machines/security/MachineWatchOffNotice';
import { useAlwaysOnLookAfter } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { useServiceCheckPlacement } from '@/components/machines/services/useServiceCheckPlacement';
import { showHealthCheckSetup } from '@/components/projects/deployments/AddCheckSetup';
import { isSameDeploymentName } from '@/components/projects/deployments/DeploymentEnvironmentCollection';
import { ServiceCheckList, type ServiceCheckSelection } from '@/components/projects/deployments/ServiceCheckList';
import { servicesFamilyCoverage } from '@/components/projects/deployments/ServicesChecks';
import { serviceCheckRowHref } from '@/components/projects/deployments/sharedServiceChecks';
import type { MachinePowerProvider } from '@/components/settings/machines/managed/machinePowerProvider';
import type { ManagedInventorySectionsState } from '@/components/store/inventory/ManagedInventorySections';
import { isConfiguredCheckResultsPartial, type ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Text } from '@/components/ui/text/Text';
import { prepareWorkflowSentenceEditorEntry } from '@/components/workflows/authoring/workflowSentenceAuthoring';
import { formatWorkflowMachineEventTitle } from '@/components/workflows/events/workflowEventFacts';
import { buildTriggerTarget, readTriggerThen, type NotificationSendTo, type TriggerThenValue } from '@/components/workflows/triggers/sessionTriggerForm';
import { subjectStarterEventSeed } from '@/components/workflows/triggers/subjectTriggerStarters';
import { resolveTriggerEditorHref } from '@/components/workflows/triggers/triggerEditorDestination';
import { formatNotificationSendTo } from '@/components/workflows/triggers/useNotificationSendToChoice';
import { useResourceAutomationPreview } from '@/components/workflows/triggers/useResourceAutomationsSection';
import { useNotifyMeChannelOptions } from '@/components/workflows/triggers/useTriggerThenOptions';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { useMachineOfflineAlert } from '@/sync/domains/machines/resources/useMachineOfflineAlert';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { t } from '@/text';

import { MachineDownGroup, MachineLookedAfterHead } from './MachineCaretaking';
import { MachineManagedInventorySection } from './MachineManagedInventorySection';
import { MachineResponseRow } from './MachineResponseRow';
import { useMachineCaretaking, type MachineCaretakingRead } from './useMachineCaretaking';

const CHECK_KINDS = ['configuredCheck'] as const;
const NO_OPEN = () => {};

/**
 * Who looks after this Machine, on the Machine page's Services tab (lab f-f1/f-f5; machine-surfaces-1204 INTENT places
 * it with what runs here). It opens on the current caretaker and what that means, with the checks of what runs here and
 * Add a check; then what happens when it goes down; then "Who looks after it": this Machine or the Home as choice rows. Choosing the Home opens, in place, how the Home keeps the provider's token and
 * what it costs; a change applies on its own press, named by its charge, through the same sequence Deploy's Setup uses.
 */
export function MachineLookedAfterBySection(props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    /** Whether it answers; null until that is known. */
    online: boolean | null;
    /** The provider its managed record names, read by the page's managed-machine owner; null when Happier did not create it. */
    provider: MachinePowerProvider | null;
    accountScope: ServerAccountScope | null;
}>) {
    const [busy, setBusy] = React.useState(false);
    const machine = React.useMemo(() => ({ id: props.machineId, name: props.machineName, online: props.online === true, provider: props.provider }),
        [props.machineId, props.machineName, props.online, props.provider]);
    const alwaysOn = useAlwaysOnLookAfter({ serverId: props.serverId, machine, disabled: busy || props.accountScope === null,
        testID: 'machine-detail.alwaysOn', presentation: 'rows' });
    const { accountScope } = props;
    const { apply } = alwaysOn;
    const presented = useLayoutPresentationActive();
    const query = React.useMemo(() => ({ scope: accountScope, machine: null, projectKey: null, presented,
        kinds: CHECK_KINDS, completeConfiguredChecks: true }), [accountScope, presented]);
    const caretaking = useMachineCaretaking({ scope: accountScope, machineId: props.machineId, online: props.online,
        enabled: presented && alwaysOn.current?.kind === 'home' });
    const onApply = React.useCallback(async () => {
        if (!accountScope) return;
        setBusy(true);
        try {
            await apply(accountScope);
        } finally {
            setBusy(false);
        }
    }, [accountScope, apply]);
    if (!alwaysOn.field || !alwaysOn.current) return null;
    const { current } = alwaysOn;
    const charge = alwaysOn.chargeTitle(false);
    const line = current.kind === 'home' ? 'lookedAfterByHomeLine' as const : 'lookedAfterByMachineLine' as const;
    return (
        <>
            <MachineManagedInventorySection query={query} groupBy="kind" openKey={null} onOpenChange={NO_OPEN}>
                {state => (
                    <MachineChecksAndResponses serverId={props.serverId} machineId={props.machineId} machineName={props.machineName}
                        scope={accountScope} state={state} title={t('alwaysOnLookAfter.lookedAfterBy', { who: current.name })}
                        online={props.online} caretaking={caretaking} homeName={current.kind === 'home' ? current.name : null}
                        line={t(`alwaysOnLookAfter.${line}`, { machine: props.machineName })} />
                )}
            </MachineManagedInventorySection>
            <ItemGroup title={t('alwaysOnLookAfter.whoLooksAfterIt')} titleRole="label" surface="none" testID="machine-detail.alwaysOn.choice">
                <View style={styles.body}>
                    {alwaysOn.field}
                    {alwaysOn.notice}
                    {alwaysOn.changed && !alwaysOn.waitsForPurchase ? (
                        <View testID="machine-detail.alwaysOn.footer" style={styles.footer}>
                            {charge ? (
                                <Text variant="meta" style={styles.billed}>{t('planSurface.billedMonthlyCancel')}</Text>
                            ) : <View style={styles.spacer} />}
                            <RoundButton testID="machine-detail.alwaysOn.cancel" size="small" display="inverted"
                                title={t('common.cancel')} disabled={busy} onPress={alwaysOn.reset} />
                            <RoundButton testID="machine-detail.alwaysOn.apply" size="small"
                                title={charge ?? t('common.save')} loading={busy}
                                disabled={busy || accountScope === null} onPress={() => void onApply()} />
                        </View>
                    ) : null}
                </View>
            </ItemGroup>
        </>
    );
}

/** Whether a saved check watches this Machine: itself, one of its services, or an Environment deployed on it. */
function watchesMachine(row: ManagedConfiguredCheckRow, machineId: string, environmentIds: ReadonlySet<string>): boolean {
    if (row.definitionFacts.kind !== 'available') return false;
    const { home } = row.definitionFacts;
    if (home?.definition.kind === 'daemon_offline') return home.definition.target.machineId === machineId;
    const subject = home?.subject ?? row.definitionFacts.subject;
    return subject?.kind === 'environment' ? environmentIds.has(subject.environmentId) : subject?.machineId === machineId;
}

/** The checks of what runs here under the section's head, then what happens when one fails or the Machine goes offline. */
function MachineChecksAndResponses(props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    scope: ServerAccountScope | null;
    state: ManagedInventorySectionsState;
    title: string;
    line: string;
    online: boolean | null;
    /** How the Home's watch goes; null while the Machine looks after itself, or the Home hasn't answered yet. */
    caretaking: MachineCaretakingRead | null;
    /** The Home that looks after the Machine; null while the Machine looks after itself. */
    homeName: string | null;
}>) {
    const { serverId, machineId, state } = props;
    const router = useRouter();
    const active = useLayoutPresentationActive();
    const census = useMachineDeploymentRoleCensus({ serverId, machineId, active });
    const { environmentIds } = census;
    const rows = React.useMemo(() => {
        const deployedHere = new Set(environmentIds);
        return state.rows.filter((row): row is ManagedConfiguredCheckRow =>
            row.kind === 'configuredCheck' && watchesMachine(row, machineId, deployedHere));
    }, [state.rows, environmentIds, machineId]);
    const checkedHere = rows.some(row => row.definitionFacts.kind === 'available' && row.definitionFacts.observerMachineId === machineId);
    const family = state.families.find(candidate => candidate.kind === 'configuredCheck');
    const selection = React.useMemo<ServiceCheckSelection>(() => ({ selectedKey: null,
        onSelect: row => router.push(serviceCheckRowHref(row) as never), onSelectedRow: NO_OPEN }), [router]);
    return (
        <>
            <MachineLookedAfterHead title={props.title} line={props.line} caretaking={props.caretaking} online={props.online}
                action={<AddMachineCheck serverId={serverId} machineId={machineId} homeId={census.value?.homeId ?? null}
                    environmentIds={environmentIds} active={active} />} />
            {checkedHere ? <ItemGroup surface="none" header="none">
                <MachineWatchOffNotice testID="machine-detail.checks.roleOff" serverId={serverId} machineId={machineId} watches="checks" />
            </ItemGroup> : null}
            {servicesFamilyCoverage(family, rows.length > 0, 'machine-detail.checks', isConfiguredCheckResultsPartial)}
            {rows.length > 0 ? (
                <ServiceCheckList testID="machine-detail.checks" rows={rows} scope={props.scope} selection={selection}
                    accessibilityLabel={t('projects.deployments.monitoring.checks')} />
            ) : null}
            <MachineDownResponses serverId={serverId} machineId={machineId} machineName={props.machineName} checks={rows}
                online={props.online} caretaking={props.caretaking} homeName={props.homeName} />
        </>
    );
}

type CheckSubject = Readonly<{ id: string; title: string }> & (
    | { open: (lifetime: ServerAccountScopeLifetime) => void; disabled?: never; subtitle?: never }
    | { open?: never; disabled: true; subtitle: string }
);

/**
 * Add a check for what runs here: an Environment deployed on this Machine, or a service the Machine watches by itself.
 * The one subject opens its form directly, several are chosen first, and with nothing to check there is no button.
 */
function AddMachineCheck(props: Readonly<{
    serverId: string;
    machineId: string;
    homeId: string | null;
    environmentIds: readonly string[];
    active: boolean;
}>) {
    const { serverId, machineId, homeId } = props;
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const { headers } = useMachineServiceEnvironments({ serverId, environmentIds: props.environmentIds, active: props.active });
    const sourceIds = React.useMemo(() => [...new Set([...headers.values()].map(header => header.projectSourceId))].sort(), [headers]);
    const sourceNames = useMachineServiceSourceNames(serverId, sourceIds, props.active);
    const services = useMachineServicesList({ serverId, machineId, active: props.active }).rows;
    const standaloneServices = React.useMemo(() => services?.filter(service =>
        !service.environmentId && (service.watchId || service.authority === 'infrastructure')) ?? [], [services]);
    const { place } = useServiceCheckPlacement(serverId, machineId, props.active && standaloneServices.length > 0);
    const subjects = React.useMemo<readonly CheckSubject[]>(() => {
        const add = (subject: Parameters<typeof subjectStarterEventSeed>[1]['subject'], controllerMachineId?: string,
            environmentName?: string, deploymentEnvironment?: DeploymentEnvironmentRefV1) => (lifetime: ServerAccountScopeLifetime) => {
            const seed = subjectStarterEventSeed('addCheck', { subject, environmentName, controllerMachineId });
            if (seed) showHealthCheckSetup(lifetime, seed, deploymentEnvironment);
        };
        // Environments of different Projects share names, so a subject says its Project first, as every Environment row does.
        const named = (header: Readonly<{ title: string; projectSourceId: string }>) => {
            const project = sourceNames.get(header.projectSourceId);
            return project && !isSameDeploymentName(project, header.title) ? `${project} · ${header.title}` : header.title;
        };
        return [
            ...(homeId === null ? [] : [...headers].map(([environmentId, header]) => ({ id: `environment:${environmentId}`, title: named(header),
                open: add({ kind: 'environment', environmentId, machineId }, machineId, header.title,
                    { serverId: homeId, projectSourceId: header.projectSourceId, environmentId }) }))),
            ...standaloneServices.flatMap((service): CheckSubject[] => {
                const placement = place(service.baseUrl, true);
                const row = { id: `service:${service.serviceId}`, title: machineServiceDisplayName(service) };
                if (placement.kind === 'refused') return [{ ...row, disabled: true, subtitle: placement.reason }];
                if (placement.kind === 'unavailable') return [];
                return [{ ...row, open: add({ kind: 'service', machineId, serviceId: service.serviceId }, placement.monitoringMachineId) }];
            }),
        ];
    }, [headers, homeId, machineId, standaloneServices, sourceNames, place]);
    const only = subjects.length === 1 ? subjects[0] : undefined;
    const choose = (subject: CheckSubject | undefined) => { if (binding?.isCurrent()) subject?.open?.(binding); };
    if (subjects.length === 0 || !binding) return null;
    const reason = subjects.every(subject => subject.disabled) ? subjects.find(subject => subject.disabled)?.subtitle : undefined;
    const button = (onPress?: () => void) => (
        <RoundButton testID="machine-detail.checks.add" size="small" display="secondary"
            title={t('projects.deployments.monitoring.addACheck')}
            leading={<Icon name="plus" size={ICON_SIZE.sm} color={theme.colors.text.primary} />}
            disabled={!onPress} onPress={onPress} />
    );
    if (reason) return <View style={styles.addCheckUnavailable}>
        {button()}
        <Text variant="meta">{reason}</Text>
    </View>;
    return (
        <DropdownMenu
            open={open}
            onOpenChange={setOpen}
            items={subjects}
            onSelect={id => choose(subjects.find(subject => subject.id === id))}
            matchTriggerWidth={false}
            placement="bottom"
            popoverAnchorAlign="end"
            popoverPhonePresentation="sheet"
            popoverAccessibilityLabel={t('projects.deployments.monitoring.addACheck')}
            trigger={({ toggle }) => button(() => { if (only) choose(only); else toggle(); })}
        />
    );
}

const DOWN_EVENTS: ReadonlySet<string> = new Set(['machine-offline', HEALTH_CHECK_EVENT_REFS_V1.failed.localId,
    HOME_MONITOR_EVENT_REFS_V1.failed.localId, HOME_MONITOR_EVENT_REFS_V1.daemonOffline.localId]);
type SavedResponse = Readonly<{ automationId: string; triggerId: string; on: boolean; workflow: string | null }>;

/** What this person's Automations do when this Machine goes down, each with what it runs; null until that is known. */
function useMachineDownAutomations(input: Readonly<{ serverId: string; machineId: string; checks: readonly ManagedConfiguredCheckRow[];
    lifetime: ServerAccountScopeLifetime | null }>) {
    const { serverId, machineId, checks, lifetime } = input;
    const { selectedRows, status } = useResourceAutomationPreview({ kind: 'machine', serverId, machineId }, { readTitles: false });
    const saved = React.useMemo<readonly SavedResponse[]>(() => [
        ...selectedRows.flatMap(({ attachment, automationId, triggerId, off, yours }) => attachment?.summary.kind === 'pluginEvent' && yours && triggerId
            && attachment.summary.eventRef.pluginId === HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 && DOWN_EVENTS.has(attachment.summary.eventRef.localId)
            ? [{ automationId, triggerId, on: !off, workflow: attachment.workflowDefinitionId }] : []),
        // A check the Home runs starts its own Automation when it fails.
        ...checks.flatMap(row => row.definitionFacts.kind === 'available' && row.definitionFacts.home
            ? [{ automationId: row.automationId, triggerId: row.triggerId, on: row.definitionFacts.home.enabled,
                workflow: row.native.workflowDefinitionId ?? null }] : []),
    ], [checks, selectedRows]);
    const inline = React.useMemo(() => [...new Set(saved.flatMap(response => response.workflow === null ? [response.automationId] : []))].sort(), [saved]);
    const sets = useWorkflowTriggerSets(React.useMemo(() => inline.length > 0
        ? { scope: 'account_inline' as const, automationIds: inline } : null, [inline]), lifetime);
    const workflowKey = [...new Set(saved.flatMap(response => response.workflow === null ? [] : [response.workflow]))].sort().join('\n');
    const [read, setRead] = React.useState<Readonly<{ key: string; definitions: ReadonlyMap<string, WorkflowDefinitionV1> }> | null>(null);
    React.useEffect(() => {
        if (workflowKey === '' || !lifetime?.isCurrent()) return;
        const controller = new AbortController();
        void Promise.all(workflowKey.split('\n').map(async (ref): Promise<readonly [string, WorkflowDefinitionV1][]> => {
            const parsed = parseWorkflowDefinitionRefV1(ref);
            if (parsed?.kind === 'builtin') {
                const builtin = resolveBuiltinWorkflowDefinitionV1(parsed.id)?.definition;
                return builtin ? [[ref, builtin]] : [];
            }
            if (parsed?.kind !== 'artifact') return [];
            // A Workflow that can't be read is not shown as one of these responses; the section below still lists it.
            return await getWorkflowDefinition({ definitionId: parsed.artifactId, signal: controller.signal, accountLifetime: lifetime })
                .then(({ definition }): readonly [string, WorkflowDefinitionV1][] => definition ? [[ref, definition]] : [], () => []);
        })).then(entries => { if (!controller.signal.aborted) setRead({ key: workflowKey, definitions: new Map(entries.flat()) }); });
        return () => controller.abort();
    }, [lifetime, workflowKey]);
    return React.useMemo(() => {
        const definitions = workflowKey === '' ? undefined : read?.key === workflowKey ? read.definitions : null;
        if (definitions === null || status !== 'ready' || (inline.length > 0 && sets.status !== 'ready')) return null;
        return saved.map(response => {
            const set = response.workflow === null ? sets.sets.find(candidate => candidate.automationId === response.automationId) : undefined;
            const definition = response.workflow === null ? undefined : definitions?.get(response.workflow);
            const target = definition ? { kind: 'inline' as const, definition } : set?.health === 'available' ? set.target : undefined;
            return { ...response, then: target ? readTriggerThen(target) : null };
        });
    }, [inline, read, saved, sets.sets, sets.status, status, workflowKey]);
}

/**
 * When it goes down (lab f-f1…f-f6): the responses an Automation can give for a Machine. A saved one says whether it is
 * on and opens where it is edited; the others open the same editor filled in for this Machine going offline. While the
 * Home looks after a Linux server, the last row is the Home's own way back in: repair over SSH.
 */
function MachineDownResponses(props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    checks: readonly ManagedConfiguredCheckRow[];
    online: boolean | null;
    caretaking: MachineCaretakingRead | null;
    homeName: string | null;
}>) {
    const { serverId, machineId, machineName } = props;
    const router = useRouter();
    const { binding: lifetime } = useServerCredentialAccountScopeBinding(serverId);
    const automations = useMachineDownAutomations({ serverId, machineId, checks: props.checks, lifetime });
    const offlineAlert = useMachineOfflineAlert({ serverId, machineId });
    const saved = (kind: TriggerThenValue['kind']) => {
        const matching = automations?.filter(automation => automation.then?.kind === kind) ?? [];
        return matching.find(automation => automation.on) ?? matching[0];
    };
    const tell = saved('notifyMe');
    const investigate = saved('sendPrompt');
    const channels = tell?.then?.kind === 'notifyMe' ? tell.then.channels : NO_CHANNELS;
    const channelOptions = useNotifyMeChannelOptions(channels.length > 0, lifetime).result;
    const channelNames = channelOptions?.kind === 'ready'
        ? channels.map(({ channelId, destination }) => formatNotificationSendTo(
            channelOptions.options.find(option => option.value === channelId)?.label ?? channelId, destination)).join(', ') : '';
    const edit = (automation: SavedResponse | undefined, name: string, definition: WorkflowDefinitionV1 | null) => {
        if (automation) {
            router.push(resolveTriggerEditorHref({ serverId, automationId: automation.automationId, triggerId: automation.triggerId }) as never);
            return;
        }
        // The entry the Events page uses for a Machine's own event: Save sets it up with this Machine as its subject.
        const route = definition && lifetime ? prepareWorkflowSentenceEditorEntry({ name, definition, nativeEvent: {
            key: `machine:${machineId}`, kind: 'machine', machineId, event: 'offline', coverage: 'live',
            occurredAt: Date.now(), sourceRevision: 0 } }, lifetime) : null;
        if (route) router.push(route as never);
    };
    const wentOffline = formatWorkflowMachineEventTitle({ event: 'offline' }, machineName);
    return (
        <MachineDownGroup caretaking={props.caretaking} online={props.online}>
            <ResponseRow testID="machine-detail.response.tellYou" title={t('alwaysOnLookAfter.tellYou')}
                line={channelNames || t('projects.deployments.monitoring.homeCheck.phoneAndDevices')}
                on={automations === null ? null : tell?.on === true || offlineAlert.enabled === true}
                onEdit={() => edit(tell, wentOffline, notifyDefinition(wentOffline))} />
            <ResponseRow testID="machine-detail.response.investigate" title={t('alwaysOnLookAfter.investigate')}
                line={t('alwaysOnLookAfter.investigateLine')} on={automations === null ? null : investigate?.on === true}
                onEdit={() => edit(investigate, t('projects.deployments.monitoring.homeCheck.investigateName', { name: machineName }),
                    promptDefinition(t('alwaysOnLookAfter.investigatePrompt', { machine: machineName })))} />
            {props.homeName === null ? null : <MachineRepairRow key={`${serverId}\u0000${machineId}`} serverId={serverId} machineId={machineId}
                machineName={machineName} homeName={props.homeName} online={props.online === true} />}
        </MachineDownGroup>
    );
}
const NO_CHANNELS: readonly NotificationSendTo[] = [];

function notifyDefinition(message: string): WorkflowDefinitionV1 | null {
    const target = buildTriggerTarget({ kind: 'notifyMe', message, title: '', channels: [] }, 'account');
    return target?.kind === 'inline' ? target.definition : null;
}

/** The prompt without an Agent yet: the editor asks who does it, as it does for any new Automation. */
function promptDefinition(prompt: string): WorkflowDefinitionV1 | null {
    const outcome = normalizeWorkflowIngress({ version: 1, defaults: { conversation: { kind: 'fresh' } }, blocks: [prompt] });
    return outcome.kind === 'parsed' ? outcome.definition : null;
}

/** A response an Automation gives. Until its Automations are known the row says neither; the Automations section below states a read that failed. */
function ResponseRow(props: Readonly<{ testID: string; title: string; line: string; on: boolean | null; onEdit: () => void }>) {
    return (
        <MachineResponseRow testID={props.testID} title={props.title} line={props.line} tone={props.on ? 'on' : 'quiet'}
            state={props.on === null ? null : t(props.on ? 'common.on' : 'common.off')}
            open={props.on === null ? null : { label: t('alwaysOnLookAfter.editInAutomations'), onPress: props.onEdit }} />
    );
}

const styles = StyleSheet.create(theme => ({
    body: { gap: theme.space.s12 },
    addCheckUnavailable: { gap: theme.space.s4, alignItems: 'flex-end', flexShrink: 1 },
    // The flow footer's anatomy: the quiet result note leads, Cancel, then the one primary naming the charge.
    footer: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    billed: { flex: 1, color: theme.colors.text.secondary },
    spacer: { flex: 1 },
}));
