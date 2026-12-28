import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierField } from '@happier-dev/plugin-ui/presentation';
import {
    DeploymentBrokerEnrollmentPackageV1Schema, type DeploymentBrokerEnrollmentPackageV1,
    DeploymentBrokerCredentialSetResultV1Schema, DeploymentBrokerCredentialWithdrawResultV1Schema,
    type SignedPrivateBrokerOperationV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readProjectSourceRepositoryIdentityV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { DEPLOYMENT_BROKER_CREDENTIAL_SET_ACTION_ID_V1, DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useProjectSource } from '@/components/projects/sources/useProjectSources';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import type { CustomModalInjectedProps } from '@/modal/types';
import { signPrivateDeploymentBrokerRequest } from '@/sync/api/deployments/deploymentActions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { privateDeploymentEnrollmentKey, privateDeploymentEnrollments as enrollments } from '@/sync/api/deployments/privateDeploymentEnrollment';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { t } from '@/text';

import { DeploymentPlatformInspectState } from './DeploymentPlatformInspectState';
import { readDeploymentActionError } from './deploymentActionOutcome';
import type { DeploymentActions } from './deploymentActions';
import { deploymentSheetStyles } from './deploymentSheet';
import type { PlatformInspectOutcome } from './platformTargetLink';

type Props = CustomModalInjectedProps & Readonly<{
    onGrantToken?: (token: string) => void;
    lifetime: ServerAccountScopeLifetime;
    projectSourceId: string;
    environmentId?: string;
    target: Parameters<DeploymentActions['checkPlatformTarget']>[0]['target'];
    platform: string;
    check: DeploymentActions['checkPlatformTarget'];
    onInspected?: (outcome: Extract<Awaited<ReturnType<DeploymentActions['checkPlatformTarget']>>, { kind: 'ready' | 'alreadyLinked' }>) => void;
}>;

type Mode = 'check' | 'enroll' | 'rotate' | 'withdraw';

function isUncertainBrokerOutcome(code: string | null): boolean {
    return code === 'broker_operation_outcome_uncertain' || code === 'outcome_unknown'
        || code === 'home_unreachable' || code === 'home_invalid' || code === 'home_unknown';
}

export function DeploymentPrivateVercelSheet(props: Props) {
    return props.onGrantToken
        ? <InstalledVercelGrantToken onToken={props.onGrantToken} onClose={props.onClose} />
        : <DeploymentPrivateVercelOperatorSheet {...props} />;
}

function BrokerTokenInput({ token, onChange, disabled = false }: Readonly<{
    token: string; onChange: (value: string) => void; disabled?: boolean;
}>) {
    const { theme } = useUnistyles();
    const fieldTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
    const label = t('projects.deployments.platformLink.homeToken');
    return <HappierField theme={fieldTheme} label={label}>
        <FieldTextInput value={token} onChangeText={onChange} autoCapitalize="none" secureTextEntry contextMenuHidden editable={!disabled}
            accessibilityLabel={label} testID="project-deployments.broker.token" />
    </HappierField>;
}

function InstalledVercelGrantToken({ onToken, onClose }: Readonly<{
    onToken: (token: string) => void; onClose: () => void;
}>) {
    const [token, setToken] = React.useState('');
    return <>
        <View style={deploymentSheetStyles.body}>
            <BrokerTokenInput token={token} onChange={setToken} />
        </View>
        <ModalCardFooterActions cancel={{ onPress: onClose }}>
            <RoundButton size="normal" title={t('common.continue')} testID="project-deployments.broker.submit"
                disabled={!token.trim()} onPress={() => {
                    onToken(token.trim());
                    setToken('');
                    onClose();
                }} />
        </ModalCardFooterActions>
    </>;
}

function DeploymentPrivateVercelOperatorSheet({ lifetime, projectSourceId, environmentId, target, platform, check, onInspected, onClose }: Props) {
    const { theme } = useUnistyles();
    const fieldTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
    const key = privateDeploymentEnrollmentKey(lifetime, projectSourceId);
    const [enrollment, setEnrollment] = React.useState(() => enrollments.read(key) ?? null);
    const [packageText, setPackageText] = React.useState('');
    const [token, setToken] = React.useState('');
    const [mode, setMode] = React.useState<Mode>('check');
    const [busy, setBusy] = React.useState(false);
    const [issue, setIssue] = React.useState<string | null>(null);
    const [saved, setSaved] = React.useState<'enrolled' | 'withdrawn' | null>(null);
    const [storageFailed, setStorageFailed] = React.useState(false);
    const [outcome, setOutcome] = React.useState<PlatformInspectOutcome | null>(null);
    const running = React.useRef<AbortController | null>(null);
    const attempted = React.useRef<SignedPrivateBrokerOperationV1 | null>(null);
    const admitted = React.useRef(false);
    const source = useProjectSource(lifetime, projectSourceId);
    React.useEffect(() => () => running.current?.abort(), []);

    const importEnrollment = () => {
        let parsed: DeploymentBrokerEnrollmentPackageV1 | null = null;
        try { parsed = DeploymentBrokerEnrollmentPackageV1Schema.parse(JSON.parse(packageText)); } catch { /* input remains editable */ }
        if (!parsed || parsed.target.projectSourceId !== projectSourceId || parsed.binding.accountId !== lifetime.scope.accountId) {
            setIssue('broker_enrollment_invalid');
            return;
        }
        setIssue(null);
        setPackageText('');
        setSaved(null);
        setEnrollment(parsed);
    };
    const choose = (next: Mode) => {
        setMode(next);
        setToken('');
        setIssue(null);
        setSaved(null);
        setOutcome(null);
    };
    const saveEnrollment = (next: DeploymentBrokerEnrollmentPackageV1) => {
        try {
            enrollments.setStrict(key, next);
            return true;
        } catch {
            setStorageFailed(true);
            return false;
        }
    };
    const run = async () => {
        if (!enrollment || running.current || !lifetime.isCurrent()) return;
        const previous = attempted.current;
        const controller = new AbortController();
        running.current = controller;
        const { signal } = controller;
        const current = () => lifetime.isCurrent() && !signal.aborted;
        setBusy(true);
        setIssue(null);
        setOutcome(null);
        setSaved(null);
        setStorageFailed(false);
        try {
            if (!previous && mode === 'withdraw' && !await Modal.confirm(t('projects.deployments.platformLink.brokerPilot.withdraw'),
                t('projects.deployments.platformLink.brokerPilot.withdrawBody'), { destructive: true })) return;
            if (!current()) return;
            if (previous && previous.request.expiresAt <= Date.now()) {
                setIssue('broker_operation_outcome_uncertain');
                return;
            }
            const reviewed = source.status === 'ready' ? source.source?.source : null;
            const repository = readProjectSourceRepositoryIdentityV1(reviewed?.repository);
            const signed = previous ?? await signPrivateDeploymentBrokerRequest({
                    lifetime, enrollment, signal,
                    source: { projectSourceId, ...(reviewed && repository ? { sourceRevision: reviewed.revision, repository } : {}) },
                    intent: mode === 'check' ? { operation: 'vercel.inspect' } : mode === 'withdraw' ? { operation: 'withdraw' }
                        : { operation: mode, token },
                });
            if (!current()) return;
            attempted.current = signed;
            if (signed.request.operation === 'vercel.inspect') {
                const result = await check({ target, projectSourceId, ...(environmentId ? { environmentId } : {}), fields: {}, controllerMachineId: null,
                    brokerInspection: signed }, { signal });
                attempted.current = null;
                if (!current()) return;
                const retained = saveEnrollment(enrollment);
                if (retained && onInspected && (result.kind === 'ready' || result.kind === 'alreadyLinked')) {
                    onInspected(result);
                    onClose();
                } else if (result.kind === 'alreadyLinked') setIssue('broker_already_linked');
                else setOutcome(result);
                return;
            }
            const withdrawing = signed.request.operation === 'withdraw';
            const execute = scopedHomeActionExecutor(lifetime.scope);
            const invoke = withdrawing || (previous && admitted.current) ? execute.confirmed : execute;
            const actionId = withdrawing ? DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 : DEPLOYMENT_BROKER_CREDENTIAL_SET_ACTION_ID_V1;
            const result = await invoke(actionId,
                { serverId: lifetime.scope.serverId, projectSourceId, brokerCredential: signed },
                { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, signal });
            if (!result.ok && (result.effectAttempted === true || result.errorCode === 'broker_operation_outcome_uncertain')) {
                admitted.current = true;
            }
            requireActionSuccess(result, actionId);
            const answer = withdrawing ? DeploymentBrokerCredentialWithdrawResultV1Schema.parse(result.result)
                : DeploymentBrokerCredentialSetResultV1Schema.parse(result.result);
            attempted.current = null;
            admitted.current = false;
            if (!current()) return;
            setToken('');
            const next = answer.status === 'withdrawn' ? null : { ...enrollment, binding: { ...enrollment.binding, resourceRevision: answer.resourceRevision } };
            setEnrollment(next);
            setMode('check');
            setSaved(next ? 'enrolled' : 'withdrawn');
            if (next) saveEnrollment(next);
            if (answer.status === 'withdrawn' && answer.localEnrollment === 'failed') setStorageFailed(true);
        } catch (error) {
            if (!current()) return;
            const refusal = readDeploymentActionError(error);
            const code = refusal.kind === 'refused' ? refusal.code : 'broker_operation_unavailable';
            if (isUncertainBrokerOutcome(code)) {
                setIssue(code);
                return;
            }
            const inspection = attempted.current?.request.operation === 'vercel.inspect';
            attempted.current = null;
            admitted.current = false;
            if (code === 'approval_canceled') return;
            if (inspection && refusal.kind === 'refused') setOutcome(refusal);
            else setIssue(code);
        } finally {
            running.current = null;
            if (current()) setBusy(false);
        }
    };
    const copy = 'projects.deployments.platformLink.brokerPilot' as const;
    const code = issue;
    const hasAttempt = attempted.current !== null;
    const uncertain = hasAttempt && isUncertainBrokerOutcome(code);
    const issueTitle = code === 'broker_enrollment_invalid' ? t(`${copy}.invalidPackage`)
        : code === 'broker_signer_unavailable' ? t(`${copy}.signerUnavailable`)
        : code === 'broker_already_linked' ? t(`${copy}.alreadyLinked`)
        : uncertain ? t(`${copy}.uncertain`) : t('projects.deployments.platformLink.refused');
    const title = !enrollment ? t(`${copy}.usePackage`) : hasAttempt ? t(`${copy}.readResult`) : t(`${copy}.${mode}`);
    const editingToken = mode === 'enroll' || mode === 'rotate';
    const primaryDisabled = !enrollment ? !packageText.trim() : editingToken && !hasAttempt && !token.trim();
    const canGoBack = mode !== 'check' && !hasAttempt;

    return <>
        <View style={deploymentSheetStyles.body}>
            {!enrollment ? <HappierField theme={fieldTheme} label={t(`${copy}.package`)} description={t(`${copy}.packageBody`)}>
                <FieldTextInput value={packageText} onChangeText={setPackageText} accessibilityLabel={t(`${copy}.package`)}
                    autoCapitalize="none" multiline testID="project-deployments.broker.package" />
            </HappierField> : <>
                <Text style={deploymentSheetStyles.lead}>{t(`${copy}.target`, { repository: enrollment.target.repository.repository,
                    project: enrollment.target.providerProjectId, account: enrollment.target.providerAccountId })}</Text>
                {mode === 'check' && !hasAttempt ? <View style={deploymentSheetStyles.fields}>
                    <SectionActionButton title={t(`${copy}.enroll`)} disabled={busy} onPress={() => choose('enroll')} />
                    <SectionActionButton title={t(`${copy}.rotate`)} disabled={busy} onPress={() => choose('rotate')} />
                    <SectionActionButton title={t(`${copy}.withdraw`)} disabled={busy} onPress={() => choose('withdraw')} />
                    <SectionActionButton title={t(`${copy}.usePackage`)} disabled={busy} onPress={() => {
                        setEnrollment(null);
                        setOutcome(null);
                        setIssue(null);
                    }} />
                </View> : null}
                {editingToken ? <BrokerTokenInput token={token} onChange={setToken} disabled={busy || hasAttempt} /> : null}
            </>}
            <DeploymentPlatformInspectState platform={platform} outcome={outcome} />
            {code ? <SurfaceStateCard size="line" kind={code === 'broker_already_linked' ? 'success' : uncertain ? 'warning' : 'error'}
                title={issueTitle} diagnosticCode={code} /> : null}
            {saved ? <SurfaceStateCard size="line" kind="success" title={t(`${copy}.${saved}`)} /> : null}
            {storageFailed ? <SurfaceStateCard size="line" kind="warning" title={t(`${copy}.storageFailed`)} /> : null}
        </View>
        <ModalCardFooterActions cancel={{ onPress: canGoBack ? () => choose('check') : onClose,
            ...(canGoBack ? { title: t('common.back') } : {}), disabled: busy }}>
            <RoundButton size="normal" testID="project-deployments.broker.submit" title={title} loading={busy}
                disabled={busy || primaryDisabled} onPress={enrollment ? () => { void run(); } : importEnrollment} />
        </ModalCardFooterActions>
    </>;
}
