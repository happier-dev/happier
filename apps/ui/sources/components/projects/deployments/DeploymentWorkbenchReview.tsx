import { deploymentBackupTargetOperands, type DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import * as React from 'react';
import { View } from 'react-native';
import { Button, ErrorState, Row, Stack, Text, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { HostDatabaseWorkbench } from '@happier-dev/plugin-ui/hostApi';
import type { EnvironmentSecretBindingV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { SAVED_SECRET_NAME_MAX_LENGTH } from '@happier-dev/protocol/profiles/backendProfileSchema';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { useSavedSecretCatalog } from '@/components/secrets/useSavedSecretCatalog';
import { presentSavedSecretReferencePicker } from '@/components/ui/forms/valueRefs/presentSavedSecretReferencePicker';
import type { CustomModalInjectedProps } from '@/modal/types';
import { randomUUID } from '@/platform/randomUUID';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import {
    DeploymentBackupStop,
    deploymentBackupAttention,
    readCurrentDeploymentBackupInput,
    useDeploymentBackupFacts,
    useDeploymentBackupOperations,
} from './DeploymentBackupControls';
import { DeployOutcomeBanner } from './DeploymentEnvironmentDetail';
import { deploymentSheetStyles, showDeploymentSheet } from './deploymentSheet';
import { readDeploymentWorkbenchLifetime, type DeploymentWorkbenchPresentationScope } from './DeploymentWorkbenchAccess';
import { useDeploymentChangePress } from './deploymentActionOutcome';
import { useDeploymentProject } from './useDeploymentProject';
import { useDeploymentPresentationDemand } from './useDeploymentPresentationDemand';
import { useDeploymentEnvironmentRecord } from './useDeploymentReads';

type BackupTarget = Parameters<NonNullable<HostDatabaseWorkbench['renderProductionBackup']>>[0];
type WriteSetup = Parameters<NonNullable<HostDatabaseWorkbench['renderWriteSetup']>>[0];
type ProviderReadSetup = Parameters<NonNullable<HostDatabaseWorkbench['renderProviderReadSetup']>>[0];
type ReadAccessSetup = Parameters<NonNullable<HostDatabaseWorkbench['renderReadAccessSetup']>>[0];
type ManagedWriteTarget = Pick<Extract<WriteSetup['target'], { kind: 'managed_deployment' }>, 'kind' | 'environment' | 'targetLinkId'>;
type Binding = Extract<EnvironmentSecretBindingV1, { purpose: 'dataRole' }>;
type SecretSource = NonNullable<Binding['source']>;
const backupCopy = 'projects.deployments.settingsSections.databaseAccess.backup';
const setupCopy = 'projects.deployments.settingsSections.databaseAccess.setup';

function useReviewEnvironment(target: Pick<BackupTarget, 'environment'>, scope: DeploymentWorkbenchPresentationScope, onApproved?: () => void) {
    const { serverId, projectSourceId, environmentId } = target.environment;
    const presented = useDeploymentPresentationDemand(true);
    const lifetime = readDeploymentWorkbenchLifetime(scope, serverId);
    const { actions, controller } = useDeploymentProject(lifetime, projectSourceId, presented);
    const record = useDeploymentEnvironmentRecord(controller, environmentId, presented);
    const approval = useActionApprovalContinuation({
        scopeKey: `${serverId}:${lifetime?.scope.accountId}:database-review:${environmentId}`,
        serverId, onExecuted: () => { onApproved?.(); void record.refresh(); },
    });
    const { openApproval, requestApproval } = approval;
    const pendingId = approval.approvalPending ? approval.approvalId : null;
    React.useEffect(() => { if (pendingId) openApproval(); }, [pendingId, openApproval]);
    const review = {
        request: requestApproval,
        pendingId,
        open: openApproval,
    };
    const detail = record.snapshot.value;
    return { actions, detail, lifetime, record, review, presented: presented.visible };
}

/** Finite, optional backup operations owned by the exact running native Environment. */
export function DeploymentWorkbenchProductionBackup({ target, scope }: Readonly<{ target: BackupTarget; scope: DeploymentWorkbenchPresentationScope }>) {
    const unavailable = t(`${backupCopy}.unavailable`);
    const { actions, detail, lifetime, review, record, presented } = useReviewEnvironment(target, scope);
    function selectConfiguration(current: DeploymentEnvironmentReadDetailV1 | null) {
        const configuration = current?.content?.backup;
        return target.kind === 'deployment_service' && current?.runtimeTargetLink?.id === target.targetLinkId
            && current.runtimeTargetLink.activeDeploymentId === target.deploymentId
            && configuration && 'configRevision' in configuration
            && configuration.sources.some(source => source.kind === 'dump' && source.service === target.serviceId)
            ? configuration : null;
    }
    const configuration = selectConfiguration(detail);
    const input = configuration && detail ? deploymentBackupTargetOperands(detail, configuration) : null;
    const backup = useDeploymentBackupFacts(actions, input, presented, null, { includeMissedSchedules: false });
    const operations = useDeploymentBackupOperations({
        actions: detail?.environment.capabilities.manage ? actions : null,
        configuration, detail: detail ?? null, lifetime, review, onSettled: backup.reload,
        readCurrentRunInput: () => readCurrentDeploymentBackupInput(record, current => {
            const configuration = selectConfiguration(current);
            return configuration ? deploymentBackupTargetOperands(current, configuration) : null;
        }),
    });
    const { lastGood } = deploymentBackupAttention(backup.facts, target.kind === 'deployment_service' ? target.serviceId : undefined);
    return <Stack gap="small">
        {/* The last backup, then the way to make a newer one beside it: the action follows from the fact. */}
        {input ? <Row gap="small" align="center" wrap>
            <Text tone="secondary" variant="meta" value={lastGood
                ? `${t(`${backupCopy}.action`)} ${formatAsOfTime(lastGood.completedAt)}`
                : backup.facts?.status === 'loading' ? t('common.loading')
                : backup.facts?.status === 'unavailable' ? unavailable : t(`${backupCopy}.empty`)} />
            {/* Stop comes before the pressed button, as on the Database page and in Settings › Backups. */}
            {operations.backingUp && operations.running ? <DeploymentBackupStop running={operations.running}
                stopTestID="database-workbench.production-backup.stop" /> : null}
            {operations.run ? <Button testID="database-workbench.production-backup.run" variant="secondary" size="small"
                title={operations.backingUp ? t('projects.deployments.checksBackingUp') : t('projects.deployments.backupRun')}
                disabled={operations.change.running} onPress={operations.run} /> : null}
        </Row> : null}
        {operations.change.outcome ? <DeployOutcomeBanner controller={operations.change.banner}
            machine={operations.machineId ?? ''} copy={operations.pressed} /> : null}
        {operations.result ? <Text tone="secondary" variant="meta" value={operations.result} /> : null}
        {record.snapshot.status === 'unavailable' ? <ErrorState layout="line" kind="unavailable"
            title={unavailable} details={record.snapshot.failure?.code} /> : null}
    </Stack>;
}

/** Creating or attaching the read-only login changes the Environment's bindings, so only who may do that is offered it. */
export function DeploymentWorkbenchReadAccessSetup({ target, setup, askManager, scope }:
    ReadAccessSetup & Readonly<{ scope: DeploymentWorkbenchPresentationScope }>) {
    const { detail, record } = useReviewEnvironment(target, scope);
    if (!detail) return record.snapshot.status === 'unavailable' ? setup : null;
    return detail.environment.capabilities.manageBindings ? setup : askManager;
}

/** Switch only this target’s read binding. The Environment Action owns permission, approval and revision. */
export function DeploymentWorkbenchProviderReadSetup({ target, scope, onConfigured }:
    ProviderReadSetup & Readonly<{ scope: DeploymentWorkbenchPresentationScope }>) {
    const translate = usePluginTranslation();
    const { actions, detail, lifetime, record, review } = useReviewEnvironment(target, scope, onConfigured);
    const change = useDeploymentChangePress(review, () => { onConfigured(); void record.refresh(); });
    if (!detail) return record.snapshot.status === 'unavailable' ? <ErrorState layout="line" kind="unavailable"
        title={t('plugins.database.readSetup.nativeUnavailable')}
        details={record.snapshot.failure?.code} onRetry={record.refresh} retryLabel={t('common.retry')} />
        : <Text tone="secondary" value={t('common.loading')} />;
    const { environment } = detail;
    if (!environment.capabilities.manageBindings) return <Text tone="secondary" value={t('plugins.database.readSetup.nativeManager')} />;
    async function switchAccess() {
        if (!actions || !lifetime?.isCurrent() || !scope.isCurrent()) return;
        await change.press(() => actions.setBindings({ environmentId: environment.id, expectedRevision: environment.revision,
            set: [], remove: [{ purpose: 'dataRole', targetLinkId: target.targetLinkId, role: 'readOnlyPassword' }] }));
    }
    return <Stack gap="small">
        <Row><Button title={translate('plugins.database.readSetup.providerReadAction', 'Use provider read-only access')}
            testID="database-workbench.read-setup.provider" variant="primary"
            disabled={!actions || !lifetime || change.running || review.pendingId !== null} onPress={switchAccess} /></Row>
        {review.pendingId && !change.banner.pending ? <Row><Button title={t('approvals.review')} onPress={review.open} /></Row> : null}
        {change.outcome ? <DeployOutcomeBanner controller={change.banner} machine={environment.controllerMachineId} copy="setting" /> : null}
    </Stack>;
}

type ManagedWriteReview = Readonly<{
    target: ManagedWriteTarget;
    scope: DeploymentWorkbenchPresentationScope;
    initialSecret: SecretSource;
}>;

/** Rebind starts at the same reference picker, then takes the selection to the existing write binding review. */
export async function showManagedDatabaseWriteRebind(target: ManagedWriteTarget, scope: DeploymentWorkbenchPresentationScope, signal: AbortSignal) {
    const lifetime = readDeploymentWorkbenchLifetime(scope, target.environment.serverId);
    if (!lifetime) return;
    const selected = await presentSavedSecretReferencePicker({
        accountLifetime: lifetime, signal, isCurrent: scope.isCurrent,
    });
    if (!selected || signal.aborted || !scope.isCurrent()) return;
    showDeploymentSheet({
        component: ManagedDatabaseWriteReview,
        props: { target, scope, initialSecret: { kind: 'secret', ref: selected.ref, resourceRevision: selected.resourceRevision } },
        title: t(`${setupCopy}.bindConnection`), testID: 'database-workbench.write-setup.rebind',
    });
}

function ManagedDatabaseWriteReview({ onClose, ...input }: ManagedWriteReview & CustomModalInjectedProps) {
    return <View style={deploymentSheetStyles.body}>
        <DeploymentWorkbenchWriteSetup {...input} code="write_connection_setup_required" onConfigured={onClose} />
    </View>;
}

/** Credentials stay inside Saved Secrets and the selected Environment's reviewed binding writer. */
export function DeploymentWorkbenchWriteSetup({ target, code, onConfigured, scope, initialSecret }:
    Omit<WriteSetup, 'target'> & Readonly<{
        target: ManagedWriteTarget | Extract<WriteSetup['target'], { kind: 'deployment_service' }>;
        scope: DeploymentWorkbenchPresentationScope;
        initialSecret?: SecretSource;
    }>) {
    const [configured, setConfiguredState] = React.useState(false);
    const setConfigured = (value: true) => { setConfiguredState(value); onConfigured(); };
    const bindingReviewed = React.useRef(false);
    const { actions, detail, lifetime, record, review } = useReviewEnvironment(target, scope, () => {
        if (bindingReviewed.current) setConfigured(true);
    });
    const manager = detail?.environment.capabilities.manage === true;
    const readOnly = code === 'read_role_setup_required';
    const ownServer = code !== 'write_connection_setup_required';
    const catalog = useSavedSecretCatalog({ scope: manager && ownServer ? lifetime?.scope ?? null : null, includeMaterial: false, demanded: false });
    const [selection, setSelection] = React.useState<SecretSource | null>(initialSecret ?? null);
    const change = useDeploymentChangePress({ ...review, request(id) {
        bindingReviewed.current = true;
        review.request(id);
    } }, () => { setConfigured(true); void record.refresh(); });
    const operation = React.useRef<AbortController | null>(null);
    React.useEffect(() => {
        const controller = new AbortController();
        operation.current = controller;
        return () => { controller.abort(); operation.current = null; };
    }, [lifetime]);
    const managedLinks = !ownServer && target.kind === 'managed_deployment'
        ? detail?.targetLinks.filter(({ targetLink }) => targetLink.role === 'data') : undefined;
    // An Environment-wide variable identifies this target when it has a single data link.
    const existing = managedLinks?.length === 1 && target.kind === 'managed_deployment'
        && managedLinks[0]?.targetLink.id === target.targetLinkId
        ? detail?.content?.bindings.find(binding => binding.purpose === 'variable'
            && binding.name === 'DIRECT_URL' && binding.phase === 'runtime' && binding.source.kind === 'secret') : undefined;
    const original = existing?.source.kind === 'secret' ? { kind: 'secret' as const,
        ref: existing.source.ref, resourceRevision: existing.source.resourceRevision } : null;
    const source = selection ?? original;
    const busy = change.running || review.pendingId !== null;
    async function choose() {
        const signal = operation.current?.signal;
        const current = () => signal?.aborted === false && scope.isCurrent() && lifetime?.isCurrent() === true;
        if (!lifetime || !signal || !current()) return;
        const selected = await presentSavedSecretReferencePicker({
            accountLifetime: lifetime, signal, isCurrent: current,
            selected: source ? { ref: source.ref, resourceRevision: source.resourceRevision } : undefined,
        });
        if (selected && current()) setSelection({ kind: 'secret', ref: selected.ref, resourceRevision: selected.resourceRevision });
    }
    async function save() {
        const signal = operation.current?.signal;
        const current = () => signal?.aborted === false && scope.isCurrent() && lifetime?.isCurrent() === true;
        if (!detail || !actions || !manager || !signal || !current()) return;
        const { environment } = detail;
        await change.press(async () => {
            let binding = source;
            if (target.kind === 'deployment_service' && ownServer && !binding) {
                if (!detail.content) return { ok: false, error: 'deployment_content_unavailable' };
                const login = readOnly ? t('plugins.database.readSetup.nativeReader') : t(`${setupCopy}.writer`);
                const suffix = ` · ${login}`;
                const context = `${detail.content.name} · ${target.serviceId}`;
                const name = context.slice(0, SAVED_SECRET_NAME_MAX_LENGTH - suffix.length).replace(/[\uD800-\uDBFF]$/u, '').trimEnd() + suffix;
                const ref = await catalog.personalMutations.create({ name,
                    value: randomUUID() }, { signal, onApprovalPending: registration => {
                    bindingReviewed.current = false;
                    review.request(registration);
                } });
                if (ref && current()) {
                    binding = { kind: 'secret', ref, resourceRevision: 1 };
                    setSelection(binding);
                }
            }
            if (!current()) return { ok: false, error: 'action_account_scope_changed' };
            if (!binding) return { ok: false, error: 'saved_secret_creation_unconfirmed' };
            const set: Binding = target.kind === 'deployment_service'
                ? { purpose: 'dataRole', service: target.serviceId, role: readOnly ? 'readOnlyPassword' : 'write', source: binding }
                : { purpose: 'dataRole', targetLinkId: target.targetLinkId, role: 'write', source: binding };
            return await actions.setBindings({ environmentId: environment.id, expectedRevision: environment.revision, set: [set], remove: [] });
        });
    }
    if (configured) return readOnly ? null : <Text tone="secondary" value={t(`${setupCopy}.ready`)} />;
    if (!detail) return record.snapshot.status === 'unavailable' ? <ErrorState layout="line" kind="unavailable"
        title={readOnly ? t('plugins.database.readSetup.nativeUnavailable') : t(`${setupCopy}.unavailable`)}
        details={record.snapshot.failure?.code} onRetry={record.refresh} retryLabel={t('common.retry')} />
        : <Text tone="secondary" value={t('common.loading')} />;
    if (!manager) return <Text tone="secondary" value={readOnly
        ? t('plugins.database.readSetup.nativeManager') : t(`${setupCopy}.manager`)} />;
    // The setup is the Review's way forward while it stands: its next step is the filled control.
    const choosing = !ownServer && !source;
    return <Stack gap="small">
        <Text value={readOnly ? t('plugins.database.readSetup.nativeBody')
            : t(`${setupCopy}.${ownServer ? 'ownBody' : source ? 'managedSelected' : 'managedBody'}`)} />
        {!ownServer ? <Row><Button title={source ? t(`${setupCopy}.changeSecret`) : t(`${setupCopy}.chooseSecret`)}
            testID="database-workbench.write-setup.secret" variant={choosing ? 'primary' : 'secondary'} disabled={busy} onPress={choose} /></Row> : null}
        <Row><Button title={readOnly ? t('plugins.database.readSetup.nativeCreate')
            : t(`${setupCopy}.${ownServer ? 'createRole' : 'bindConnection'}`)} variant={choosing ? 'secondary' : 'primary'}
            testID={readOnly ? 'database-workbench.read-setup.save' : 'database-workbench.write-setup.save'}
            disabled={busy || !actions || !lifetime || (ownServer ? !source && !catalog.personalMutationsAvailable : !source)}
            onPress={save} /></Row>
        {review.pendingId && !change.banner.pending ? <Row><Button title={t('approvals.review')} onPress={review.open} /></Row> : null}
        {change.outcome ? <DeployOutcomeBanner controller={change.banner} machine={detail.environment.controllerMachineId} copy="setting" /> : null}
    </Stack>;
}
