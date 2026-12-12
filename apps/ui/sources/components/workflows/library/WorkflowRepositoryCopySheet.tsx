import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { WORKFLOW_REPOSITORY_DIRECTORY_V1, WorkflowRepositoryPathV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { useBottomEdgeBar } from '@/modal/components/card/bottomFooterExtent';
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
    Modal.show({ component: WorkflowRepositoryCopySheet, props,
        chrome: { kind: 'card', title: t('workflows.destination.repository.copy'), phonePresentation: 'sheet' } });
}

function WorkflowRepositoryCopySheet({ definitionId, lifetime, onRemove, onClose }: CopyProps & CustomModalInjectedProps) {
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
    const { theme } = useUnistyles();
    // On a phone sheet the action row ends the content: it reports its reach so a notice stands above it.
    const onActionsLayout = useBottomEdgeBar(theme.space.s12);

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

    if (!lifetime.isCurrent()) return null;
    if (written) return <View style={styles.sheet} testID="workflow-repository-copy:saved">
        <SurfaceStateCard size="line" kind="success" title={t('workflows.destination.repository.copySucceeded')} reason={written} />
        <View onLayout={onActionsLayout} style={styles.actions}>
            {onRemove ? <RoundButton size="small" display="inverted" title={t('workflows.destination.repository.removeFromLibrary')}
                testID="workflow-repository-copy:remove" onPress={() => { if (!lifetime.isCurrent()) return; onClose(); onRemove(); }} /> : null}
            <RoundButton size="small" title={t('common.close')} onPress={onClose} />
        </View>
    </View>;
    return <ScrollView contentContainerStyle={styles.sheet} keyboardShouldPersistTaps="handled" testID="workflow-repository-copy">
        {exported ? <>
            <WorkflowRepositoryTarget testID="workflow-repository-copy:checkout" target={target} lifetime={lifetime}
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
        <View onLayout={onActionsLayout} style={styles.actions}>
            <RoundButton size="small" display="inverted" title={t('common.cancel')} onPress={onClose} />
            {exported ? <RoundButton size="small" title={t(replacement ? 'workflows.destination.repository.replace' : 'workflows.destination.repository.copy')}
                disabled={!project || !pathValid || pending} loading={pending} testID="workflow-repository-copy:write" onPress={() => { void copy(); }} /> : null}
        </View>
    </ScrollView>;
}

const styles = StyleSheet.create(theme => ({
    sheet: { gap: theme.space.s8, padding: theme.space.s12 },
    yaml: { ...Typography.mono(), color: theme.colors.text.secondary },
    directory: { ...Typography.mono(), color: theme.colors.text.tertiary },
    actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: theme.space.s8 },
}));
