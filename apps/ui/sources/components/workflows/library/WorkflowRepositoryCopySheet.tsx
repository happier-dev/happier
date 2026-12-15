import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { WORKFLOW_REPOSITORY_DIRECTORY_V1, WorkflowRepositoryPathV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalChromeCardConfig } from '@/modal/types';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { serverAccountScopeKeySuffix, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { exportRepositoryWorkflowCopy, readRepositoryCopyDestination, writeRepositoryWorkflowCopy } from '@/sync/domains/workflows/workflowRepositoryActions';
import { isWorkflowProjectTarget, type WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { t } from '@/text';
import { resolveWorkflowProblemPresentation, type WorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';
import { WorkflowRepositoryTarget } from './WorkflowRepositorySection';

type CopyProps = Readonly<{
    definitionId: string;
    lifetime: ServerAccountScopeLifetime;
    onRemove?: () => void;
}>;

export function showWorkflowRepositoryCopySheet(props: CopyProps) {
    if (!props.lifetime.isCurrent()) return;
    Modal.show({ component: WorkflowRepositoryCopySheet, props, chrome: copySheetChrome() });
}

/** The sheet's head, and its footer once there is something to copy (or, after the copy, to close). */
function copySheetChrome(footer?: React.ReactNode): CustomModalChromeCardConfig {
    return { kind: 'card', title: t('workflows.destination.repository.copy'), phonePresentation: 'sheet',
        ...(footer ? { footer } : {}) };
}

function WorkflowRepositoryCopySheet({ definitionId, lifetime, onRemove, onClose, setChrome }: CopyProps & CustomModalInjectedProps) {
    const [target, setTarget] = React.useState<WorkflowAuthoringTarget | null>(null);
    const [filename, setFilename] = React.useState('');
    const [exported, setExported] = React.useState<{ yaml: string } | null>(null);
    const [failure, setFailure] = React.useState<WorkflowProblemPresentation | null>(null);
    const [written, setWritten] = React.useState<string | null>(null);
    const [pending, setPending] = React.useState(false);
    const [replacement, setReplacement] = React.useState<string | null>(null);
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    const operation = React.useRef<AbortController | null>(null);
    const project = target && isWorkflowProjectTarget(target) && target.directory ? target : null;
    const path = `${WORKFLOW_REPOSITORY_DIRECTORY_V1}/${filename}`;
    const pathValid = WorkflowRepositoryPathV1Schema.safeParse(path).success;
    const approval = useActionApprovalContinuation({ scopeKey: `workflow-repository-copy:${serverAccountScopeKeySuffix(lifetime.scope)}`,
        serverId: lifetime.scope.serverId, onExecuted: () => {} });

    React.useEffect(() => {
        if (!lifetime.isCurrent()) { onClose(); return; }
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => { controller.abort(); onClose(); });
        setFailure(null);
        void exportRepositoryWorkflowCopy({ definitionId, accountLifetime: lifetime, signal: controller.signal }).then(result => {
            if (controller.signal.aborted) return;
            setExported(result);
            const stem = result.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
            setFilename(`${stem || 'workflow'}.yaml`);
        }, error => {
            if (!controller.signal.aborted) setFailure(resolveWorkflowProblemPresentation(error));
        });
        return () => { controller.abort(); operation.current?.abort(); retirement.dispose(); };
    }, [attempt, definitionId, lifetime, onClose]);

    const copy = async () => {
        if (!project || !exported || !pathValid || !lifetime.isCurrent() || operation.current) return;
        const controller = new AbortController();
        operation.current = controller;
        const current = () => !controller.signal.aborted && lifetime.isCurrent();
        const address = { project, accountLifetime: lifetime, signal: controller.signal };
        setPending(true);
        setFailure(null);
        try {
            const result = await writeRepositoryWorkflowCopy(address, path, exported.yaml, replacement, approval.requestApproval);
            if (!result || !current()) return;
            if (result.success) { setWritten(path); return; }
            let existingHash: string | null = null;
            if (result.kind === 'conflict') {
                setReplacement(null);
                const stat = await readRepositoryCopyDestination(address, path);
                if (!current()) return;
                if (stat.success && stat.exists && stat.contentHash) {
                    existingHash = stat.contentHash;
                    setReplacement(existingHash);
                }
            }
            const problem = resolveWorkflowProblemPresentation(new WorkflowActionError({
                message: result.error, rawCode: result.kind === 'conflict' ? 'currentness_conflict' : result.errorCode ?? null,
                rawDetails: result.kind === 'conflict' ? { errorCode: result.errorCode } : undefined,
            }));
            setFailure(existingHash ? { ...problem,
                title: t('files.repositoryTree.rename.conflicts.title'), message: path,
            } : problem);
        } catch (error) {
            if (current()) setFailure(resolveWorkflowProblemPresentation(error));
        } finally {
            operation.current = null;
            if (current()) setPending(false);
        }
    };

    const onCopy = useEventCallback(() => { void copy(); });
    const onRemoveCopy = useEventCallback(() => { if (!lifetime.isCurrent() || !onRemove) return; onClose(); onRemove(); });
    const canCopy = Boolean(project) && pathValid && !pending;
    const footer = React.useMemo(() => {
        if (written) return <ModalCardFooterActions>
            {onRemove ? <RoundButton display="secondary" title={t('workflows.destination.repository.removeFromLibrary')}
                testID="workflow-repository-copy:remove" onPress={onRemoveCopy} /> : null}
            <RoundButton title={t('common.close')} onPress={onClose} />
        </ModalCardFooterActions>;
        if (!exported) return undefined;
        return <ModalCardFooterActions cancel={{ onPress: onClose, testID: 'workflow-repository-copy:cancel' }}>
            <RoundButton title={t(replacement ? 'workflows.destination.repository.replace' : 'workflows.destination.repository.copy')}
                disabled={!canCopy} loading={pending} testID="workflow-repository-copy:write" onPress={onCopy} />
        </ModalCardFooterActions>;
    }, [written, exported, replacement, canCopy, pending, onClose, onCopy, onRemove, onRemoveCopy]);
    useModalCardChrome(setChrome, React.useMemo(() => copySheetChrome(footer), [footer]));

    if (!lifetime.isCurrent()) return null;
    if (written) return <View style={styles.sheet} testID="workflow-repository-copy:saved">
        <SurfaceStateCard size="line" kind="success" title={t('workflows.destination.repository.copySucceeded')} reason={written} />
    </View>;
    return <ScrollView contentContainerStyle={styles.sheet} keyboardShouldPersistTaps="handled" testID="workflow-repository-copy">
        {exported ? <>
            <WorkflowRepositoryTarget testID="workflow-repository-copy:checkout" target={target} lifetime={lifetime} onLeave={onClose}
                onChange={value => { if (!operation.current) { setTarget(value); setReplacement(null); setFailure(null); } }} />
            {/* The file name continues the repository's workflow folder, drawn in the field before the text. */}
            <FieldTextInput testID="workflow-repository-copy:path" accessibilityLabel={t('common.path')}
                leading={<Text style={styles.directory}>{WORKFLOW_REPOSITORY_DIRECTORY_V1}/</Text>}
                value={filename} onChangeText={value => { setFilename(value); setReplacement(null); setFailure(null); }}
                autoCapitalize="none" autoCorrect={false} monospace editable={!pending} />
            <Text style={styles.yaml} selectable testID="workflow-repository-copy:yaml">{exported.yaml}</Text>
        </> : !failure ? <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} /> : null}
        {failure ? <SurfaceStateCard size="line" kind="error" title={failure.title} reason={failure.message}
            action={exported ? undefined : { label: t('common.retry'), onPress: retry }} /> : null}
        {approval.approvalPending ? <ActionApprovalPendingNotice presentation="line" message={t('approvals.waitingForYou')}
            summary={approval.approvalSummary} onOpenApproval={approval.openApproval} /> : null}
    </ScrollView>;
}

const styles = StyleSheet.create(theme => ({
    sheet: { gap: theme.space.s8, padding: theme.space.s12 },
    yaml: { ...Typography.mono(), color: theme.colors.text.secondary },
    directory: { ...Typography.mono(), color: theme.colors.text.tertiary },
}));
