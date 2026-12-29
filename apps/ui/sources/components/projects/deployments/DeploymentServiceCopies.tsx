import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierFieldStepper } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { DeploymentServiceCopiesResultV1Schema, type DeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentSavedServiceCopiesV1, resolveDeploymentCopiesPerComputerV1, type DeploymentCopiesPerComputerV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import type { DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Text } from '@/components/ui/text/Text';
import { useMachineServicesList } from '@/components/machines/services/useMachineServicesList';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { DeploymentServiceCopiesUnavailableV1Schema } from '@happier-dev/protocol/local/services/nativeRuntimeFactsV1';
import { t } from '@/text';
import { formatRelativeTime } from '@/utils/time/formatShortRelativeTime';
import { DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createActionApprovalContinuation, type ActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { deploymentControllerActionTarget, type DeploymentActions } from './deploymentActions';
import { readDeploymentMachineOnline } from './deploymentPresentation';
import { readDeploymentActionError } from './deploymentActionOutcome';

type CopiesAction = DeploymentActions['setServiceCopies'];
type CopiesResult = Awaited<ReturnType<CopiesAction>>;
type MachineList = Pick<ReturnType<typeof useMachineServicesList>, 'rows'>;
type Machine = Readonly<{ id: string; name: string }>;
type ObservedMachine = Readonly<{ rows: MachineList['rows']; offline: boolean }>;
type CopiesContextValue = Readonly<{
    environment: DeploymentEnvironmentHeaderV1;
    accountScope: ServerAccountScope;
    wanted: ReadonlyMap<string, DeploymentCopiesPerComputerV1>;
    dataServices?: DeploymentServiceCopiesScopeProps['dataServices'];
    machines: readonly Machine[];
    observed: ReadonlyMap<string, ObservedMachine>;
    apply: CopiesAction;
    requestApproval: (registration: ActionApprovalContinuation) => void;
    refresh: () => void;
}>;
const CopiesContext = React.createContext<CopiesContextValue | null>(null);
function describeCopiesFailure(code: string, reason: unknown = code): string {
    const restriction = DeploymentServiceCopiesUnavailableV1Schema.safeParse(reason).data;
    return restriction ? t(`projects.deployments.overviewStatus.copies.${restriction}`)
        : `${t('projects.deployments.overviewStatus.copies.failed')} (${code})`;
}

const NO_COUNTS: ReadonlyMap<string, DeploymentCopiesPerComputerV1> = new Map();

function ReadCopiesMachine(props: Readonly<{
    serverId: string; environmentId: string; machineId: string; active: boolean;
    report: (machineId: string, value: ObservedMachine) => void;
}>) {
    const { rows } = useMachineServicesList({
        serverId: props.serverId, environmentId: props.environmentId, machineId: props.machineId, active: props.active,
    });
    const offline = useServerScopedMachine(props.serverId, props.machineId, readDeploymentMachineOnline) === false;
    const { report, machineId } = props;
    React.useEffect(() => report(machineId, { rows, offline }), [machineId, rows, offline, report]);
    return null;
}

export type DeploymentServiceCopiesScopeProps = Readonly<{
    environment: DeploymentEnvironmentHeaderV1;
    accountId: string;
    definition: DeploymentEnvironmentContentV1['definition'];
    dataServices?: NonNullable<DeploymentEnvironmentContentV1['template']>['data'];
    serverId: string;
    machines: readonly Machine[];
    active: boolean;
    local?: Readonly<{ machineId: string; rows: MachineList['rows']; offline: boolean }>;
    apply: CopiesAction;
    requestApproval: (registration: ActionApprovalContinuation) => void;
    refresh: () => void;
    children: React.ReactNode;
}>;

/** Reuse the live list once per computer for all service rows. */
export function DeploymentServiceCopiesScope(props: DeploymentServiceCopiesScopeProps) {
    const { definition, local } = props;
    const [saved, setSaved] = React.useState<{ definition: typeof definition; wanted: ReadonlyMap<string, DeploymentCopiesPerComputerV1> }>();
    React.useEffect(() => {
        let current = true;
        void readDeploymentSavedServiceCopiesV1(definition).then(entries => {
            if (current) setSaved({ definition, wanted: new Map(entries.map(({ service, copies }) => [service, copies] as const)) });
        }, () => {
            if (current) setSaved({ definition, wanted: NO_COUNTS });
        });
        return () => { current = false; };
    }, [definition]);
    const wanted = saved?.definition === definition ? saved.wanted : NO_COUNTS;
    const [remote, setRemote] = React.useState<ReadonlyMap<string, ObservedMachine>>(() => new Map());
    const report = React.useCallback((id: string, value: ObservedMachine) => {
        setRemote(previous => new Map(previous).set(id, value));
    }, []);
    const observed = React.useMemo(() => local ? new Map(remote).set(local.machineId, local) : remote, [remote, local]);
    const { environment, dataServices, machines, apply, requestApproval, refresh, serverId, accountId } = props;
    const context = React.useMemo(() => ({ environment, wanted, dataServices, machines, observed, apply, requestApproval, refresh,
        accountScope: { serverId, accountId } }),
        [environment, wanted, dataServices, machines, observed, apply, requestApproval, refresh, serverId, accountId]);
    return <CopiesContext.Provider value={context}>
        {machines.filter(machine => machine.id !== local?.machineId).map(machine => (
            <ReadCopiesMachine key={machine.id} serverId={props.serverId} environmentId={environment.id}
                machineId={machine.id} active={props.active} report={report} />
        ))}
        {props.children}
    </CopiesContext.Provider>;
}

export function DeploymentServiceCopies({ service }: Readonly<{ service: string }>) {
    const scope = React.useContext(CopiesContext);
    return scope ? <CopiesField key={`${scope.environment.id}:${service}`} service={service} scope={scope} /> : null;
}

function CopiesField({ service, scope }: Readonly<{ service: string; scope: CopiesContextValue }>) {
    const { theme } = useUnistyles();
    const [change, setChange] = React.useState<{ revision: number; copies: DeploymentCopiesPerComputerV1 }>();
    const [pending, setPending] = React.useState(false);
    const applying = React.useRef(false);
    const [failure, setFailure] = React.useState<string>();
    const [settled, setSettled] = React.useState<{ copies: DeploymentCopiesPerComputerV1; result: CopiesResult }>();
    const revision = Math.max(scope.environment.revision, settled?.result.revision ?? 0);
    const operation = settled?.result.revision === revision ? settled : undefined;
    const rows = scope.machines.map(machine => ({
        ...machine, offline: scope.observed.get(machine.id)?.offline,
        row: scope.observed.get(machine.id)?.rows?.find(row => row.deployment?.service.composeService === service),
        result: operation?.result.members.find(result => result.machineId === machine.id),
    }));
    const first = rows.find(machine => machine.row)?.row;
    // Compose may declare the number as text or as a variable.
    const declared = Number(first?.configuration?.replicas ?? 1);
    const wanted = operation?.copies ?? scope.wanted.get(service) ?? (Number.isInteger(declared) && declared > 0 ? declared : 1);
    const refusal = scope.dataServices?.some(data => data.service === service) ? 'database'
        : rows.find(machine => machine.row?.configuration?.copiesUnavailable)?.row?.configuration?.copiesUnavailable;
    const copies = change?.revision === revision ? change.copies : wanted;
    const setCopies = (value: DeploymentCopiesPerComputerV1) => setChange({ revision, copies: value });
    const automatic = typeof copies !== 'number';
    // The control follows the installed service facts, including the native reason to keep one copy.
    if (!first && !refusal && !scope.wanted.has(service)) return null;
    const title = t(rows.length > 1 ? 'projects.deployments.overviewStatus.copies.perComputer' : 'projects.deployments.overviewStatus.copies.title');

    const applyCopies = async () => {
        if (applying.current) return;
        applying.current = true;
        setPending(true);
        setFailure(undefined);
        const input = { environmentId: scope.environment.id, service, copies, expectedRevision: revision };
        const release = () => { applying.current = false; setPending(false); };
        const onSucceeded = (result: CopiesResult) => {
            setSettled({ copies, result });
            scope.refresh();
            release();
        };
        const onFailed = (code: string, details?: unknown) => {
            const partial = DeploymentServiceCopiesResultV1Schema.safeParse({ ...readRecord(details), ok: true });
            if (partial.success) {
                onSucceeded(partial.data);
            } else {
                if (!isActionApprovalDeclinedErrorCode(code)) {
                    setFailure(describeCopiesFailure(code, readRecord(details).reason));
                }
                release();
            }
        };
        try {
            onSucceeded(await scope.apply(input, {
                externalActionTarget: deploymentControllerActionTarget(scope.environment.controllerMachineId ?? null),
            }));
        } catch (error) {
            const outcome = readDeploymentActionError(error);
            if (outcome.kind === 'approval') {
                scope.requestApproval(createActionApprovalContinuation<CopiesResult, typeof DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1>({
                    artifactId: outcome.artifactId, actionId: DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1,
                    scope: scope.accountScope, expectedInput: { ...input, serverId: scope.accountScope.serverId },
                    onSucceeded, onFailed: (code, failure) => onFailed(code, failure?.details),
                }));
            } else {
                onFailed(outcome.kind === 'refused' ? outcome.code : 'deployment_invalid',
                    outcome.kind === 'refused' ? outcome.failure?.details : undefined);
            }
        }
    };
    const inputs = [
        { key: 'least', label: t('projects.deployments.overviewStatus.copies.least'), min: 1, max: automatic ? copies.most : 1 },
        { key: 'most', label: t('projects.deployments.overviewStatus.copies.most'), min: automatic ? copies.least : 1, max: Number.MAX_SAFE_INTEGER },
        { key: 'targetCpu', label: t('projects.deployments.overviewStatus.copies.targetCpu'), min: 1, max: 100 },
    ] as const;
    const stepper = (id: string, label: string, value: number, min: number, max: number, onChange: (value: number) => void) =>
        <HappierFieldStepper testID={`deployment-copies-${id}-${service}`} compact
            colors={resolveFieldBoxColors(theme, 'idle')} focusColor={theme.colors.border.focus}
            decreaseLabel={`${t('common.decrease')} ${label}`} increaseLabel={`${t('common.increase')} ${label}`}
            disabled={pending || (refusal !== undefined && value === 1)} canDecrement={value > min}
            canIncrement={refusal === undefined && value < max}
            onStep={step => onChange(Math.max(min, Math.min(max, value + step)))}
            renderSymbol={symbol => <Text>{symbol}</Text>}
        ><Text style={styles.value}>{value}</Text></HappierFieldStepper>;
    const hasModes = !refusal || automatic;
    return <View style={styles.block} testID={`deployment-service-copies-${service}`}>
        {/* Labels stand over their controls and the controls share one line. A narrow row moves the numbers and Apply
            under the choice together, the same way in both modes. */}
        <View style={styles.controls}>
            {hasModes && <View style={styles.field}><Text variant="meta" style={styles.quiet}>{title}</Text><SegmentedTabBar<'fixed' | 'automatic'>
                tabs={[
                    { id: 'fixed', label: t('projects.deployments.overviewStatus.copies.fixed') },
                    { id: 'automatic', label: t('projects.deployments.overviewStatus.copies.automatic'), disabled: refusal !== undefined },
                ]}
                activeTabId={automatic ? 'automatic' : 'fixed'} disabled={pending}
                onSelectTab={mode => {
                    if (mode === 'automatic' && typeof copies === 'number') setCopies({ least: 1, most: Math.max(2, copies), targetCpu: 80 });
                    if (mode === 'fixed' && typeof copies !== 'number') {
                        setCopies(refusal ? 1 : resolveDeploymentCopiesPerComputerV1(copies, first?.runningCopies ?? copies.least));
                    }
                }}
                role="radiogroup" segmentSizing="content" testIDPrefix={`deployment-copies-mode-${service}`}
                accessibilityLabel={title}
            /></View>}
            <View style={styles.numbers}>
                {automatic ? inputs.map(({ key, label, min, max }) => <View key={key} style={styles.field}>
                    <Text variant="meta" style={styles.quiet}>{label}</Text>
                    {stepper(key, label, copies[key], min, max, value => setCopies({ ...copies, [key]: value }))}
                </View>) : <View style={styles.field}>
                    {!hasModes && <Text variant="meta" style={styles.quiet}>{title}</Text>}
                    {stepper('stepper', title, copies, 1, Number.MAX_SAFE_INTEGER, setCopies)}
                </View>}
                <View style={styles.apply}><RoundButton testID={`deployment-copies-apply-${service}`} size="small" display="secondary" loading={pending} disabled={pending || (refusal !== undefined && (copies !== 1 || wanted === 1))}
                title={t('projects.deployments.overviewStatus.copies.apply')} onPress={() => void applyCopies()} /></View>
            </View>
        </View>
        {automatic && <Text variant="meta" style={styles.quiet}>{t('projects.deployments.overviewStatus.copies.cpuBasis')}</Text>}
        {!automatic && rows.length > 1 && <Text variant="meta" style={styles.quiet}>{t('projects.deployments.overviewStatus.copies.total',
            { copies: copies * rows.length, computers: rows.length })}</Text>}
        {refusal && <Text variant="meta" style={styles.quiet}>{t(`projects.deployments.overviewStatus.copies.${refusal}`)}</Text>}
        {rows.map(machine => {
            const running = machine.row?.runningCopies ?? machine.result?.running;
            const status = machine.offline || machine.result?.state === 'unreachable'
                ? t('projects.deployments.overviewStatus.copies.offline')
                : typeof wanted !== 'number'
                    ? running === undefined
                        ? t('projects.deployments.overviewStatus.copies.wantedRange', wanted)
                        : t('projects.deployments.overviewStatus.copies.runningInRange', { ...wanted, running })
                    : running === undefined ? t('projects.deployments.overviewStatus.copies.wanted', { wanted })
                        : t('projects.deployments.overviewStatus.copies.running', { running, wanted });
            const reason = machine.result?.state === 'failed' ? machine.result.reason : undefined;
            const failureDetail = reason ? describeCopiesFailure(reason) : undefined;
            const last = typeof wanted !== 'number' && !machine.offline ? machine.row?.lastCopyChange : undefined;
            const changeReason = last?.reason === 'cpu' && last.cpuPercent !== undefined
                ? t('projects.deployments.overviewStatus.copies.changeCpu', { percent: last.cpuPercent })
                : last ? t(`projects.deployments.overviewStatus.copies.changeReason.${last.reason}`) : undefined;
            // A change that left the count alone has no counts to tell; only a failed one still says why.
            const lastChange = !last || !changeReason ? null
                : last.from !== last.to ? t('projects.deployments.overviewStatus.copies.lastChange',
                    { from: last.from, to: last.to, when: formatRelativeTime(last.when), reason: changeReason })
                    : last.reason === 'reviewed' || last.reason === 'cpu' ? null
                        : `${changeReason} (${formatRelativeTime(last.when)})`;
            return <Text key={machine.id} variant="meta">{rows.length > 1 ? `${machine.name} · ` : ''}{status}
                {failureDetail ? ` · ${failureDetail}` : ''}
                {lastChange ? ` · ${lastChange}` : ''}
            </Text>;
        })}
        {failure && <Text variant="meta">{failure}</Text>}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    // Shrinks to the row or page that holds it, so its lines wrap instead of running past the edge.
    block: { alignItems: 'flex-start', gap: theme.space.s8, flexShrink: 1, minWidth: 0, maxWidth: '100%', marginTop: theme.space.s12 },
    controls: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: theme.space.s12, maxWidth: '100%' },
    numbers: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: theme.space.s6, flexShrink: 1, minWidth: 0, maxWidth: '100%' },
    field: { alignItems: 'flex-start', gap: theme.space.s6, maxWidth: '100%' },
    // The small button centres on the controls' line.
    apply: { minHeight: HAPPIER_PAGE_METRICS.controlHeightPx, justifyContent: 'center' },
    // Room for two digits, so stepping past nine moves nothing.
    value: { minWidth: theme.space.s24, textAlign: 'center', fontVariant: ['tabular-nums'] },
    quiet: { color: theme.colors.text.secondary },
}));
