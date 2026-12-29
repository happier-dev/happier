import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierFieldStepper } from '@happier-dev/plugin-ui/presentation';
import { DeploymentServiceCopiesResultV1Schema, type DeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentSavedServiceCopiesV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import type { DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Text } from '@/components/ui/text/Text';
import { useMachineServicesList } from '@/components/machines/services/useMachineServicesList';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { DeploymentServiceCopiesUnavailableV1Schema } from '@happier-dev/protocol/local/services/nativeRuntimeFactsV1';
import { t } from '@/text';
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
    wanted: ReadonlyMap<string, number>;
    dataServices?: DeploymentServiceCopiesScopeProps['dataServices'];
    machines: readonly Machine[];
    observed: ReadonlyMap<string, ObservedMachine>;
    apply: CopiesAction;
    requestApproval: (registration: ActionApprovalContinuation) => void;
    refresh: () => void;
}>;
const CopiesContext = React.createContext<CopiesContextValue | null>(null);
const NO_COUNTS: ReadonlyMap<string, number> = new Map();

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
    const [saved, setSaved] = React.useState<{ definition: typeof definition; wanted: ReadonlyMap<string, number> }>();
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
    const [change, setChange] = React.useState<{ revision: number; copies: number }>();
    const [pending, setPending] = React.useState(false);
    const applying = React.useRef(false);
    const [failure, setFailure] = React.useState<string>();
    const [settled, setSettled] = React.useState<{ copies: number; result: CopiesResult }>();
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
                if (!isActionApprovalDeclinedErrorCode(code)) setFailure(code);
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
    return <View style={{ alignItems: 'flex-start', gap: 4 }} testID={`deployment-service-copies-${service}`}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <Text variant="meta">{title}</Text>
            <HappierFieldStepper testID={`deployment-copies-stepper-${service}`} compact
                colors={resolveFieldBoxColors(theme, 'idle')} focusColor={theme.colors.border.focus}
                decreaseLabel={`${t('common.decrease')} ${title}`} increaseLabel={`${t('common.increase')} ${title}`}
                disabled={pending || (refusal !== undefined && copies === 1)} canDecrement={copies > 1}
                canIncrement={refusal === undefined && copies < Number.MAX_SAFE_INTEGER}
                onStep={step => setChange(previous => ({ revision,
                    copies: Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, (previous?.revision === revision ? previous.copies : wanted) + step)) }))}
                renderSymbol={symbol => <Text>{symbol}</Text>}
            ><Text>{copies}</Text></HappierFieldStepper>
            <RoundButton testID={`deployment-copies-apply-${service}`} size="small" display="secondary" loading={pending} disabled={pending || (refusal !== undefined && (copies !== 1 || wanted === 1))}
                title={t('projects.deployments.overviewStatus.copies.apply')} onPress={() => void applyCopies()} />
        </View>
        {rows.length > 1 && <Text variant="meta">{t('projects.deployments.overviewStatus.copies.total',
            { copies: copies * rows.length, computers: rows.length })}</Text>}
        {refusal && <Text variant="meta">{t(`projects.deployments.overviewStatus.copies.${refusal}`)}</Text>}
        {rows.map(machine => {
            const running = machine.row?.runningCopies ?? machine.result?.running;
            const status = machine.offline || machine.result?.state === 'unreachable'
                ? t('projects.deployments.overviewStatus.copies.offline')
                : running === undefined ? t('projects.deployments.overviewStatus.copies.wanted', { wanted })
                    : t('projects.deployments.overviewStatus.copies.running', { running, wanted });
            const reason = machine.result?.state === 'failed' ? machine.result.reason : undefined;
            const restriction = reason ? DeploymentServiceCopiesUnavailableV1Schema.safeParse(reason).data : undefined;
            const failureDetail = restriction ? t(`projects.deployments.overviewStatus.copies.${restriction}`)
                : reason ? `${t('projects.deployments.overviewStatus.copies.failed')} (${reason})` : undefined;
            return <Text key={machine.id} variant="meta">{rows.length > 1 ? `${machine.name} · ` : ''}{status}
                {failureDetail ? ` · ${failureDetail}` : ''}
            </Text>;
        })}
        {failure && <Text variant="meta">{t('projects.deployments.overviewStatus.copies.failed')} ({failure})</Text>}
    </View>;
}
