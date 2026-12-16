import * as React from 'react';
import { useRouter } from 'expo-router';

import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { WorkflowDefinitionCreateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import type { SessionAuthoringDraft } from '@/components/sessions/authoring/draft/sessionAuthoringDraft';
import type { resolveAutomationAuthoringAvailability } from '@/components/sessions/new/modules/automationFeatureGate';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useWorkflowRunNowController } from '@/components/workflows/run/useWorkflowRunNowController';
import { formatTriggerSetSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { DEFAULT_NEW_SESSION_AUTOMATION_DRAFT, type NewSessionAutomationDraft, type NewSessionAutomationTriggerDraft } from '@/sync/domains/automations/automationDraft';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    buildNewSessionAutomationHandoffSeed,
    readNewSessionAutomationCreatePrerequisite,
    storeNewSessionAutomationHandoffSeed,
    type NewSessionAutomationComposerCapture,
    type NewSessionAutomationHandoffResult,
} from '@/sync/domains/workflows/newSessionAutomationHandoffSeed';
import { randomUUID } from '@/platform/randomUUID';
import { validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { createWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { isWorkflowProjectTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { createWorkflowDefinitionRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';
import { navigateWithBlurOnWeb } from '@/utils/platform/navigateWithBlurOnWeb';
import type { NewSessionComposerDocument } from './useNewSessionComposerDocument';

type Availability = ReturnType<typeof resolveAutomationAuthoringAvailability>;
export type NewSessionAutomationIncomplete = Extract<NewSessionAutomationHandoffResult, { kind: 'incomplete' }>
    | Readonly<{ kind: 'incomplete'; reason: 'account_unavailable' | Exclude<Availability, 'available'> }>;

export type NewSessionAutomationControls = Readonly<{
    availability: Availability;
    triggers: readonly NewSessionAutomationTriggerDraft[];
    replaceTriggers?: (rows: readonly NewSessionAutomationTriggerDraft[]) => void;
    readPrompt: () => string;
    openEditor: (rows: readonly NewSessionAutomationTriggerDraft[]) => NewSessionAutomationIncomplete | null;
}>;

export type NewSessionAutomationSubmit = Readonly<{
    label: string;
    disabled: boolean;
    pending: boolean;
    submit: (input?: Readonly<{ textOverride?: string; hasStagedAttachments: boolean }>) => Promise<void>;
}>;

type CreatedAutomation = Readonly<{
    receipt: WorkflowDefinitionCreateResultV1;
    lifetime: ServerAccountScopeLifetime;
    project: WorkflowProjectTargetV1;
    triggers: NewSessionAutomationDraft['triggers'];
}>;

export function useNewSessionAutomationCreation(params: Readonly<{
    availability: Availability;
    draft: NewSessionAutomationDraft;
    setDraft: React.Dispatch<React.SetStateAction<NewSessionAutomationDraft>>;
    accountLifetime: ServerAccountScopeLifetime | null;
    buildAuthoringDraft: (automation: NewSessionAutomationDraft) => SessionAuthoringDraft;
    readComposer: () => NewSessionAutomationComposerCapture | null;
    composerDocument: NewSessionComposerDocument;
    router: Pick<ReturnType<typeof useRouter>, 'push'>;
}>) {
    const { availability, draft, setDraft, accountLifetime, buildAuthoringDraft, readComposer, composerDocument, router } = params;
    const buildSeed = React.useCallback((automation: NewSessionAutomationDraft, snapshot: NewSessionAutomationComposerCapture | null) => (
        buildNewSessionAutomationHandoffSeed({
            draftId: automation.pendingAutomationId ?? randomUUID(),
            authoring: buildAuthoringDraft(automation),
            automation,
            ...(snapshot === null ? {} : { composer: snapshot }),
        })
    ), [buildAuthoringDraft]);

    const handoff = React.useCallback((automation: NewSessionAutomationDraft): NewSessionAutomationIncomplete | null => {
        if (availability !== 'available') return { kind: 'incomplete', reason: availability };
        if (!accountLifetime?.isCurrent()) return { kind: 'incomplete', reason: 'account_unavailable' };
        const seed = buildSeed(automation, readComposer());
        if (seed.kind === 'incomplete') return seed;
        const seedId = storeNewSessionAutomationHandoffSeed(seed, accountLifetime);
        navigateWithBlurOnWeb(() => router.push({
            pathname: '/workflows/new',
            params: { newSessionDraftSeedId: seedId, serverId: accountLifetime.scope.serverId },
        } as never));
        return null;
    }, [accountLifetime, availability, buildSeed, readComposer, router]);

    const openEditor = React.useCallback((triggers: readonly NewSessionAutomationTriggerDraft[]) => (
        handoff({ ...draft, triggers, enabled: true })
    ), [draft, handoff]);
    const replaceTriggers = React.useCallback((triggers: readonly NewSessionAutomationTriggerDraft[]) => {
        setDraft((current) => triggers.length === 0 ? DEFAULT_NEW_SESSION_AUTOMATION_DRAFT : {
            ...current, triggers, enabled: true, creationMode: 'composer',
            // The saved draft keeps the rows, so the definition's identity comes from the first one (`readSyncedSessionAutomationDraft`).
            pendingAutomationId: current.pendingAutomationId ?? triggers[0]?.clientId ?? null,
        });
    }, [setDraft]);
    const readPrompt = React.useCallback(() => readComposer()?.text ?? '', [readComposer]);
    const controls: NewSessionAutomationControls = React.useMemo(() => ({
        availability, triggers: draft.triggers, readPrompt, openEditor,
        ...(availability === 'available' || draft.creationMode === 'composer' ? { replaceTriggers } : {}),
    }), [availability, draft.creationMode, draft.triggers, openEditor, readPrompt, replaceTriggers]);

    // Read from the same draft Create builds, so the composer says what's missing before the press.
    const composerAutomation = draft.creationMode === 'composer' && draft.triggers.length > 0;
    const missing = React.useMemo(() => composerAutomation ? readNewSessionAutomationCreatePrerequisite(buildAuthoringDraft(draft)) : null,
        [buildAuthoringDraft, composerAutomation, draft]);
    const [created, setCreated] = React.useState<CreatedAutomation | null>(null);
    const [savedWithoutSchedule, setSavedWithoutSchedule] = React.useState<Readonly<{
        definitionId: WorkflowDefinitionCreateResultV1['definitionId'];
        lifetime: ServerAccountScopeLifetime;
    }> | null>(null);
    const [failure, setFailure] = React.useState<string | null>(null);
    const [pending, setPending] = React.useState(false);
    const inFlight = React.useRef(false);
    const lastAcceptedId = React.useRef<string | null>(null);
    const submit = React.useCallback<NewSessionAutomationSubmit['submit']>(async (input) => {
        const definitionId = draft.pendingAutomationId;
        if (inFlight.current || !definitionId || lastAcceptedId.current === definitionId || missing !== null
            || availability !== 'available' || !accountLifetime?.isCurrent() || !composerDocument.isCurrent()) return;
        setCreated(null);
        setFailure(null);
        const snapshot = composerDocument.captureSubmissionSnapshot(input?.textOverride);
        if (!snapshot) {
            setFailure(t('workflows.triggers.composerSentence.editorCannotOpen'));
            return;
        }
        if (input?.hasStagedAttachments || snapshot.attachments.some((attachment) => attachment.content !== undefined)) {
            setFailure(t('workflows.issue.unsupported_persisted_attachment'));
            return;
        }
        const seed = buildSeed(draft, snapshot);
        if (seed.kind === 'incomplete' || seed.project === null || !isWorkflowProjectTarget(seed.project)) {
            setFailure(t('workflows.triggers.composerSentence.editorCannotOpen'));
            return;
        }
        const validation = validateWorkflowEditorDraft(seed.draft);
        if (!validation.valid || !validation.normalizedDefinition) {
            setFailure(t('workflows.triggers.composerSentence.writePromptFirst'));
            return;
        }
        const triggers = seed.triggers.flatMap(({ clientId, definition }) => {
            const id = AutomationTriggerIdSchema.safeParse(clientId);
            return definition.kind === 'schedule' && id.success
                ? [{ triggerId: id.data, trigger: { ...definition, enabled: true as const } }]
                : [];
        });
        if (triggers.length === 0 || triggers.length !== seed.triggers.length) {
            setFailure(t('workflows.triggers.composerSentence.editorCannotOpen'));
            return;
        }
        inFlight.current = true;
        setPending(true);
        try {
            const receipt = await createWorkflowDefinition({
                definitionId,
                definition: validation.normalizedDefinition,
                metadata: { title: seed.name || snapshot.text.trim().split('\n')[0] || t('workflows.page.untitled'),
                    ...(seed.description === null ? {} : { description: seed.description }) },
                schedule: { project: seed.project, triggers },
                accountLifetime,
                signal: composerDocument.scopeSignal,
            });
            lastAcceptedId.current = receipt.definitionId;
            if (!accountLifetime.isCurrent() || !composerDocument.isCurrent()) return;
            composerDocument.clearAcceptedSnapshot(snapshot);
            setDraft((current) => current.pendingAutomationId === definitionId ? DEFAULT_NEW_SESSION_AUTOMATION_DRAFT : current);
            setSavedWithoutSchedule(null);
            setCreated({ receipt, lifetime: accountLifetime, project: seed.project, triggers: seed.triggers });
        } catch (error) {
            if (accountLifetime.isCurrent() && composerDocument.isCurrent()) {
                const recovery = error instanceof WorkflowActionError ? error.actionFailure?.workflowScheduleRecovery : undefined;
                if (recovery?.definitionId === definitionId) {
                    setSavedWithoutSchedule({ definitionId: recovery.definitionId, lifetime: accountLifetime });
                }
                setFailure(formatWorkflowProblemMessage(error));
            }
        } finally {
            inFlight.current = false;
            setPending(false);
        }
    }, [accountLifetime, availability, buildSeed, composerDocument, draft, missing, setDraft]);
    const automationSubmit: NewSessionAutomationSubmit | undefined = composerAutomation
        ? { label: t('workflows.triggers.composerSentence.createAutomation'), disabled: missing !== null || availability !== 'available'
            || !accountLifetime?.isCurrent(), pending, submit }
        : undefined;
    const confirmation = created?.lifetime === accountLifetime && accountLifetime?.isCurrent() ? created : null;
    const recovery = savedWithoutSchedule?.lifetime === accountLifetime
        && savedWithoutSchedule.definitionId === draft.pendingAutomationId && accountLifetime?.isCurrent()
        ? savedWithoutSchedule : null;
    const runNow = useWorkflowRunNowController(accountLifetime, confirmation?.receipt.definitionId);
    const openCreated = () => {
        const definitionId = confirmation?.receipt.definitionId ?? recovery?.definitionId;
        if (!definitionId || !accountLifetime?.isCurrent()) return;
        navigateWithBlurOnWeb(() => router.push(createWorkflowDefinitionRoute(
            definitionId, accountLifetime.scope.serverId,
        )));
    };
    const runCreated = async () => {
        if (!confirmation?.lifetime.isCurrent()) return;
        const { receipt, lifetime, project } = confirmation;
        const result = await runNow.runNow({
            source: { kind: 'saved', definitionId: receipt.definitionId, revision: receipt.revision },
            reviewedDefinition: receipt.definition, project, metadata: { title: receipt.metadata.title },
            isInvocationCurrent: lifetime.isCurrent,
        });
        if (result && lifetime.isCurrent()) navigateWithBlurOnWeb(() => router.push(createWorkflowRunRoute(result.run.id, lifetime.scope.serverId)));
    };
    const status = confirmation
        ? { kind: 'created' as const, when: formatTriggerSetSummary(confirmation.triggers.map(({ definition }) => definition), { form: 'clause' }) }
        : recovery && failure ? { kind: 'failed' as const, message: failure, savedDefinition: true }
            : automationSubmit && missing ? { kind: 'needs' as const, missing }
                : automationSubmit && failure ? { kind: 'failed' as const, message: failure } : null;
    return { controls, handoff, automationSubmit, status, openCreated, runCreated, runPending: runNow.pendingRunId !== null && runNow.isPending(runNow.pendingRunId),
        runRejoin: runNow.retainedRequest?.unresolved === true,
        dismissStatus: () => { setCreated(null); setSavedWithoutSchedule(null); setFailure(null); } };
}
