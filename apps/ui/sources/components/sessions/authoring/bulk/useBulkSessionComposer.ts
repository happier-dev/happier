import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { useCallback, useMemo, useRef, useState } from 'react';
import type { ExistingSessionCapabilityDelta, ExistingSessionChangeSet } from '@happier-dev/protocol/sessions/authoring/existingSessionFieldApplication';
import { planExistingSessionChanges, type ExistingSessionChangePlan, type ExistingSessionPlanningTarget } from '@happier-dev/protocol/sessions/authoring/existingSessionPlanner';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { UiActionExecutorContext } from '@/sync/ops/actions/defaultActionExecutor';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { randomUUID } from '@/platform/randomUUID';
import { useComposerTextSelector, useComposerTextStore } from '@/components/sessions/agentInput/composerTextStore';
import { bulkChangeTargetKey, executeBulkSessionChanges, isBulkSessionRetryable, orderBulkSessionChangeRows, projectBulkSessionInitialRows,
    readBulkWorkChangeApplicability, summarizeBulkSessionChanges, type BulkRunMessageTarget, type BulkSessionChangePlan, type BulkSessionChangeRow, type BulkWorkSelection } from './executeBulkSessionChanges';

type Submission = Readonly<{ selection: ExistingSessionChangeSet; text: string; targets: readonly ExistingSessionPlanningTarget[];
    runMessageTargets: readonly BulkRunMessageTarget[];
    runMessageLocalIds?: ReadonlyMap<string, string>;
    expectedAccountId?: string;
    skippedTargets: ExistingSessionChangePlan['skippedTargets']; messageLocalId?: string }>;

function planSubmission(snapshot: Submission): BulkSessionChangePlan {
    const planned = planExistingSessionChanges(snapshot.selection, snapshot.targets, snapshot.text, snapshot.messageLocalId);
    const runMessages = hasMessageText(snapshot.text) ? snapshot.runMessageTargets.map(target => ({
        actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
        input: {
            message: snapshot.text,
            recipient: { kind: 'execution_run', runId: target.runId },
            localId: snapshot.runMessageLocalIds?.get(bulkChangeTargetKey(target)),
        },
        targets: [target],
    })) : [];
    return { ...planned, stages: [...planned.stages, ...runMessages],
        skippedTargets: [...snapshot.skippedTargets, ...planned.skippedTargets] };
}
const hasMessageText = (text: string) => text.length > 0;
const NO_RUN_TARGETS: readonly BulkRunMessageTarget[] = [];
/** Pending chips are local intent. Only Send and explicit Retry cross the Action boundary. */
export function useBulkSessionComposer(input: Readonly<{
    targets: readonly ExistingSessionPlanningTarget[];
    runMessageTargets?: readonly BulkRunMessageTarget[];
    workSelection?: BulkWorkSelection;
    skippedTargets?: ExistingSessionChangePlan['skippedTargets'];
    initialText?: string;
    executeConfirmed?: Parameters<typeof executeBulkSessionChanges>[0]['executeConfirmed'];
    context?: UiActionExecutorContext;
}>) {
    const runMessageTargets = input.runMessageTargets ?? NO_RUN_TARGETS;
    const agentSwitchingEnabled = useFeatureEnabled('sessions.agentSwitching');
    const textStore = useComposerTextStore(() => input.initialText ?? '');
    const hasMessage = useComposerTextSelector(textStore, hasMessageText);
    const [selection, setPendingSelection] = useState<ExistingSessionChangeSet>({});
    // Field edits replace the field selection; Skills/MCP item intent is owned by setCapabilityItem and kept.
    const setSelection = useCallback((next: Omit<ExistingSessionChangeSet, 'capabilityDeltas'>) => {
        setPendingSelection(previous => ({ ...next, ...(previous.capabilityDeltas ? { capabilityDeltas: previous.capabilityDeltas } : {}) }));
    }, []);
    const setCapabilityItem = useCallback((delta: ExistingSessionCapabilityDelta) => {
        setPendingSelection(previous => ({
            ...previous,
            capabilityDeltas: [...(previous.capabilityDeltas ?? []).filter(item => item.kind !== delta.kind || item.id !== delta.id), delta],
        }));
    }, []);
    const [rows, setRows] = useState<readonly BulkSessionChangeRow[]>([]);
    const [submitting, setSubmitting] = useState(false);
    const running = useRef(false);
    const submitted = useRef<Submission | null>(null);
    const frontDoor = useMemo(() => createFrontDoorActionExecute(), []);
    const getPlan = useCallback(() => planSubmission({ selection, targets: input.targets, runMessageTargets,
        text: textStore.getPrompt(), skippedTargets: input.skippedTargets ?? [] }),
    [selection, input.targets, runMessageTargets, textStore, input.skippedTargets]);
    // Consequences depend on empty/nonempty text. The exact text is read only by Send.
    const consequencePlan = useMemo(getPlan, [getPlan, hasMessage]);
    const consequences = useMemo(() => summarizeBulkSessionChanges(consequencePlan), [consequencePlan]);
    const applicability = useMemo(() => input.workSelection
        ? readBulkWorkChangeApplicability(consequencePlan, input.workSelection) : undefined, [consequencePlan, input.workSelection]);
    const run = useCallback(async (snapshot: Submission, planned: BulkSessionChangePlan) => {
        running.current = true;
        setSubmitting(true);
        const allAddresses = [...snapshot.targets.map(target => target.address), ...(hasMessageText(snapshot.text) ? snapshot.runMessageTargets : [])];
        const initialRows = projectBulkSessionInitialRows(planned, [...new Map(allAddresses.map(address => [
            bulkChangeTargetKey(address), address,
        ])).values()]);
        const keys = new Set(initialRows.map(row => bulkChangeTargetKey(row.target)));
        setRows(previous => orderBulkSessionChangeRows([
            ...previous.filter(row => !keys.has(bulkChangeTargetKey(row.target))),
            ...initialRows,
        ]));
        const updateRow = (row: BulkSessionChangeRow) => setRows(previous => orderBulkSessionChangeRows([
            ...previous.filter(old => bulkChangeTargetKey(old.target) !== bulkChangeTargetKey(row.target)), row,
        ]));
        try {
            await executeBulkSessionChanges({ plan: planned, executeConfirmed: input.executeConfirmed ?? frontDoor.confirmed,
                context: input.context, onSendStarted: updateRow, onResult: updateRow });
        } finally {
            running.current = false;
            setSubmitting(false);
        }
    }, [input.executeConfirmed, input.context, frontDoor]);
    const send = useCallback(() => {
        if (running.current) return Promise.resolve();
        const text = textStore.getPrompt();
        const snapshot: Submission = { selection, text, targets: input.targets, runMessageTargets,
            skippedTargets: input.skippedTargets ?? [], expectedAccountId: input.context?.expectedAccountId,
            // Distinct Runs in one Session share its Pending queue and must have distinct input IDs.
            ...(hasMessageText(text) ? { messageLocalId: randomUUID(),
                runMessageLocalIds: new Map(runMessageTargets.map(target => [bulkChangeTargetKey(target), randomUUID()])) } : {}) };
        const plan = planSubmission(snapshot);
        if (plan.unsupportedFields.length || !plan.stages.length) return Promise.resolve();
        submitted.current = snapshot;
        return run(snapshot, plan);
    }, [run, selection, textStore, input.targets, runMessageTargets, input.skippedTargets, input.context?.expectedAccountId]);
    const retryFailed = useCallback((onlyTarget?: BulkSessionChangeRow['target']) => {
        const snapshot = submitted.current;
        if (!snapshot || running.current || snapshot.expectedAccountId !== input.context?.expectedAccountId) return Promise.resolve();
        const failed = new Set(rows.filter(row => isBulkSessionRetryable(row)
            && (!onlyTarget || bulkChangeTargetKey(row.target) === bulkChangeTargetKey(onlyTarget))).map(row => bulkChangeTargetKey(row.target)));
        const submittedKeys = new Set(snapshot.targets.map(target => bulkChangeTargetKey(target.address)));
        // Settings intent is frozen, while the planner consumes the current target facts.
        // A successful engine switch must not be requested again with its old expected Agent.
        const targets = input.targets.filter(target => submittedKeys.has(bulkChangeTargetKey(target.address))
            && failed.has(bulkChangeTargetKey(target.address)));
        const submittedRunKeys = new Set(snapshot.runMessageTargets.map(bulkChangeTargetKey));
        const retryRuns = runMessageTargets.filter(target => {
            const key = bulkChangeTargetKey(target);
            return submittedRunKeys.has(key) && failed.has(key);
        });
        if (!targets.length && !retryRuns.length) return Promise.resolve();
        const retry = { ...snapshot, targets, runMessageTargets: retryRuns };
        return run(retry, planSubmission(retry));
    }, [rows, run, input.targets, runMessageTargets, input.context?.expectedAccountId]);
    return { textStore, setText: textStore.setPrompt, selection, setSelection, setCapabilityItem, rows, submitting, getPlan, consequences, applicability, agentSwitchingEnabled,
        canSend: !submitting && consequencePlan.stages.length > 0 && consequencePlan.unsupportedFields.length === 0,
        failedTargets: rows.filter(isBulkSessionRetryable).map(row => row.target), send, retryFailed };
}
