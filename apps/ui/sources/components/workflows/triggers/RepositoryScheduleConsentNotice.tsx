import * as React from 'react';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceFreshnessLine, SurfaceFreshnessOnSheetProvider } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { RepositoryWorkflowFileReview } from '@/components/workflows/presentation/RepositoryWorkflowFileReview';
import { resolveRepositoryWorkflowProblem } from '@/components/workflows/presentation/repositoryWorkflowPresentation';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { RepositoryWorkflowDefinition } from '@/sync/domains/workflows/workflowRepositoryActions';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';

/**
 * Why a schedule doesn't start its repository file, beside that schedule: that file or one it calls waits for this
 * person's yes. It names the last time that was due and refused for it, and opens the files for the yes.
 */
export function RepositoryScheduleConsentNotice(props: Readonly<{
    testID: string;
    /** Which file waits. */
    reason: string;
    set: WorkflowTriggerSetV1 | null;
    accountLifetime: ServerAccountScopeLifetime;
    /** The files are being read again for the review. */
    busy: boolean;
    disabled: boolean;
    onReview: () => void;
}>): React.ReactElement {
    const automationId = props.set?.automationId;
    const runs = useWorkflowRunWindow(`automation:${automationId ?? ''}`, { accountLifetime: props.accountLifetime,
        enabled: automationId !== undefined });
    const last = runs.rows[0]?.summary;
    const refusedAt = last?.errorCode === 'approval_required' ? Date.parse(last.createdAt) : null;
    return <SurfaceFreshnessOnSheetProvider>
        <SurfaceFreshnessLine testID={props.testID} tone="warning" busy={props.busy}
            reason={[props.reason,
            ...(refusedAt === null ? [] : [t('workflows.destination.repository.scheduleDidNotStart', { time: formatMoment(refusedAt, Date.now()) })])].join('\n')}
            action={{ testID: `${props.testID}-review`, label: t('workflows.destination.repository.reviewFile'),
                disabled: props.busy || props.disabled, onPress: props.onReview }} />
    </SurfaceFreshnessOnSheetProvider>;
}

type ReviewSheetProps = Readonly<{
    files: readonly Pick<RepositoryWorkflowDefinition, 'workflow' | 'path' | 'consent' | 'yaml'>[];
    /** The steps of a Run that starts by itself still ask first. */
    stepsAsk: boolean;
    accountLifetime: ServerAccountScopeLifetime;
    /** Records the yes for exactly the files shown; throws what refused it. */
    onApprove: () => Promise<void>;
}>;

const reviewTitle = (files: ReviewSheetProps['files']) => t(files.length === 1 ? 'workflows.destination.repository.reviewFile'
    : 'workflows.destination.repository.reviewFiles');

/** The files as they are now, and the one yes that lets a schedule start them. */
export function showRepositoryWorkflowFileReview(props: ReviewSheetProps): void {
    Modal.show({ component: RepositoryWorkflowFileReviewSheet, props,
        chrome: { kind: 'card', title: reviewTitle(props.files), phonePresentation: 'sheet',
            scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'lg' }, testID: 'repository-workflow-review' } });
}

function RepositoryWorkflowFileReviewSheet({ files, stepsAsk, accountLifetime, onApprove, onClose, setChrome }: ReviewSheetProps & CustomModalInjectedProps) {
    const mounted = useMountedRef();
    const [approving, setApproving] = React.useState(false);
    const [problem, setProblem] = React.useState<string | null>(null);
    React.useEffect(() => {
        const retirement = accountLifetime.onRetire(onClose);
        return () => retirement.dispose();
    }, [accountLifetime, onClose]);
    const approve = React.useCallback(async () => {
        setApproving(true);
        setProblem(null);
        try {
            await onApprove();
            if (mounted.current) onClose();
        } catch (error) {
            if (!mounted.current) return;
            const { title, message } = resolveRepositoryWorkflowProblem(error);
            setProblem(message ?? title);
            setApproving(false);
        }
    }, [mounted, onApprove, onClose]);
    useModalCardChrome(setChrome, React.useMemo(() => ({ kind: 'card' as const, title: reviewTitle(files),
        subtitle: stepsAsk
            ? t(files.length === 1 ? 'workflows.destination.repository.approveFileNoteAsks' : 'workflows.destination.repository.approveFilesNoteAsks')
            : t(files.length === 1 ? 'workflows.destination.repository.approveFileNote' : 'workflows.destination.repository.approveFilesNote'),
        footer: <ModalCardFooterActions status={problem} statusTestID="repository-workflow-review-problem"
            cancel={{ onPress: onClose, disabled: approving, testID: 'repository-workflow-review-cancel' }}>
            <RoundButton testID="repository-workflow-review-approve" title={t(files.length === 1 ? 'workflows.destination.repository.approveFile'
                : 'workflows.destination.repository.approveFiles')}
                loading={approving} disabled={approving} onPress={() => { void approve(); }} />
        </ModalCardFooterActions> }), [approve, approving, files, onClose, problem, stepsAsk]));
    return <RepositoryWorkflowFileReview untitled files={files} />;
}
