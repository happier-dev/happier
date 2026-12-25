import { SurfaceStateCard } from '@/components/ui/surfaces';
import { describeWorkflowOperationProblem } from '@/components/workflows/presentation/workflowProblemPresentation';
import { isNoOwnComputerReachable } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { isWorkflowOperationErrorCode } from '@/sync/domains/workflows/workflowActionError';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import type { InputFieldOptionsState } from './inputFieldOptionsStore';

export function ActionInputOptionsNotice(props: Readonly<{
    state: Pick<InputFieldOptionsState, 'errorCode' | 'diagnostic' | 'requestId'>;
    retry?: (() => void) | undefined;
}>) {
    const code = props.state.errorCode ?? null;
    // The options owner's typed refusal reads through the Action failure presenter's closed codes; anything it does not
    // name keeps the title alone, with the code under Technical details.
    const reason = isNoOwnComputerReachable(props.state.diagnostic) ? t('workflows.start.choicesNeedOwnComputer')
        : isWorkflowOperationErrorCode(code) ? describeWorkflowOperationProblem(code).message
        : resolveActionExecutionErrorMessage({ errorCode: code }, '', { closedCodesOnly: true }) || undefined;
    const diagnosticDetail = [props.state.diagnostic?.reason, props.state.requestId].filter(Boolean).join(' · ');
    return (
        <SurfaceStateCard
            kind="error"
            size="line"
            title={t('workflows.start.choicesFailed')}
            {...(reason === undefined ? {} : { reason })}
            diagnosticCode={code}
            diagnosticDetail={diagnosticDetail || null}
            {...(props.retry === undefined ? {} : { action: { label: t('common.retry'), onPress: props.retry } })}
        />
    );
}
