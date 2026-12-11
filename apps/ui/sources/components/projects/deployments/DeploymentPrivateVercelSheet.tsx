import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierField } from '@happier-dev/plugin-ui/presentation';
import {
    DeploymentBrokerEnrollmentPackageV1Schema, type DeploymentBrokerEnrollmentPackageV1,
    type SignedPrivateBrokerOperationV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readProjectSourceRepositoryIdentityV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';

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
import { preparePrivateDeploymentBrokerRequest } from '@/sync/api/deployments/deploymentActions';
import { serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createPersistentUiState } from '@/sync/domains/state/persistentUiState';
import { t } from '@/text';

import { DeploymentPlatformInspectState } from './DeploymentPlatformInspectState';
import { readDeploymentActionError } from './deploymentActionOutcome';
import type { DeploymentActions } from './deploymentActions';
import { deploymentSheetStyles } from './deploymentSheet';
import type { PlatformInspectOutcome } from './platformTargetLink';

// The imported package is public metadata. The token exists only in the form and the sealing call.
const enrollments = createPersistentUiState('private-vercel-enrollment-v1', value => {
    const parsed = DeploymentBrokerEnrollmentPackageV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
});

type Props = CustomModalInjectedProps & Readonly<{
    lifetime: ServerAccountScopeLifetime;
    projectSourceId: string;
    environmentId: string;
    target: Parameters<DeploymentActions['checkPlatformTarget']>[0]['target'];
    platform: string;
    check: DeploymentActions['checkPlatformTarget'];
}>;

type Mode = 'check' | 'enroll' | 'rotate' | 'withdraw';

function isUncertainBrokerOutcome(code: string | null): boolean {
    return code === 'broker_operation_outcome_uncertain' || code === 'outcome_unknown'
        || code === 'home_unreachable' || code === 'home_invalid' || code === 'home_unknown';
}

export function DeploymentPrivateVercelSheet({ lifetime, projectSourceId, environmentId, target, platform, check, onClose }: Props) {
    const { theme } = useUnistyles();
    const fieldTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
    const key = serverAccountScopedResourceKey(lifetime.scope, projectSourceId);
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
    const saveEnrollment = (next: DeploymentBrokerEnrollmentPackageV1 | null) => {
        try {
            if (next) enrollments.set(key, next);
            else enrollments.remove(key);
        } catch { setStorageFailed(true); }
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
            const answer = previous?.request.operation === 'vercel.inspect' ? { kind: 'inspection' as const, signed: previous }
                : await preparePrivateDeploymentBrokerRequest(previous ? { lifetime, signal, signed: previous } : {
                    lifetime, enrollment, signal,
                    source: { projectSourceId, ...(reviewed && repository ? { sourceRevision: reviewed.revision, repository } : {}) },
                    intent: mode === 'check' ? { operation: 'vercel.inspect' } : mode === 'withdraw' ? { operation: 'withdraw' }
                        : { operation: mode, token },
                    onSigned: signed => { attempted.current = signed; },
                });
            if (!current()) return;
            if (answer.kind === 'inspection') {
                const result = await check({ target, projectSourceId, environmentId, fields: {}, controllerMachineId: null,
                    brokerInspection: answer.signed }, { signal });
                attempted.current = null;
                if (!current()) return;
                saveEnrollment(enrollment);
                if (result.kind === 'alreadyLinked') setIssue('broker_already_linked');
                else setOutcome(result);
                return;
            }
            attempted.current = null;
            setToken('');
            const next = mode === 'withdraw' ? null : { ...enrollment, binding: { ...enrollment.binding, resourceRevision: answer.resourceRevision } };
            setEnrollment(next);
            setMode('check');
            setSaved(next ? 'enrolled' : 'withdrawn');
            saveEnrollment(next);
        } catch (error) {
            if (!current()) return;
            const refusal = readDeploymentActionError(error);
            const code = refusal.kind === 'refused' ? refusal.code : 'broker_operation_unavailable';
            if (!isUncertainBrokerOutcome(code)) attempted.current = null;
            setIssue(code);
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
                {editingToken ? <HappierField theme={fieldTheme} label={t('projects.deployments.platformLink.homeToken')}>
                    <FieldTextInput value={token} onChangeText={setToken} autoCapitalize="none" secureTextEntry contextMenuHidden editable={!busy && !hasAttempt}
                        accessibilityLabel={t('projects.deployments.platformLink.homeToken')} testID="project-deployments.broker.token" />
                </HappierField> : null}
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
