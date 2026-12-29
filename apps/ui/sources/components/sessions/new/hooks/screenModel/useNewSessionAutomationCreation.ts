import * as React from 'react';
import { useRouter } from 'expo-router';

import { shortenAutomationDefinitionName } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { WorkflowDefinitionCreateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowTriggerProjectV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import type { SessionAuthoringDraft } from '@/components/sessions/authoring/draft/sessionAuthoringDraft';
import type { resolveAutomationAuthoringAvailability } from '@/components/sessions/new/modules/automationFeatureGate';
import { publishWorkflowTriggerPostWriteFailure } from '@/components/workflows/presentation/workflowPostWriteNotice';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useWorkflowRunNowController } from '@/components/workflows/run/useWorkflowRunNowController';
import { formatTriggerSetSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { useTriggerPresetCustody } from '@/components/workflows/triggers/TriggerArmCustodyRow';
import { lowerTriggerSentenceStart } from '@/components/workflows/triggers/lowerTriggerSentenceStart';
import { hasElapsedOnceSchedule } from '@/components/workflows/triggers/triggerSchedule';
import { DEFAULT_NEW_SESSION_AUTOMATION_DRAFT, type NewSessionAutomationDraft, type NewSessionAutomationTriggerDraft } from '@/sync/domains/automations/automationDraft';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    buildNewSessionAutomationHandoffSeed,
    readNewSessionAutomationPrerequisite,
    storeNewSessionAutomationHandoffSeed,
    type NewSessionAutomationComposerCapture,
    type NewSessionAutomationHandoffResult,
    type NewSessionAutomationPreset,
} from '@/sync/domains/workflows/newSessionAutomationHandoffSeed';
import { randomUUID } from '@/platform/randomUUID';
import { validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { listWorkflowTriggerSets, saveUnheldTriggerSet } from '@/sync/domains/workflows/workflowTriggerActions';
import { createWorkflowDefinition, getWorkflowDefinition, isWorkflowDefinitionConflictError, updateWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { toWorkflowTriggerProject } from '@/sync/domains/workflows/workflowProjectTarget';
import { createWorkflowDefinitionRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';
import { navigateWithBlurOnWeb } from '@/utils/platform/navigateWithBlurOnWeb';
import type { NewSessionComposerDocument } from './useNewSessionComposerDocument';

type Availability = ReturnType<typeof resolveAutomationAuthoringAvailability>;
export type NewSessionAutomationIncomplete = Extract<NewSessionAutomationHandoffResult, { kind: 'incomplete' }>
    | Readonly<{ kind: 'incomplete'; reason: 'account_unavailable' | Exclude<Availability, 'available'> }>
    | Readonly<{ kind: 'incomplete'; reason: 'organization_unavailable'; message: string }>;

export type NewSessionAutomationControls = Readonly<{
    availability: Availability;
    triggers: readonly NewSessionAutomationTriggerDraft[];
    replaceTriggers?: (rows: readonly NewSessionAutomationTriggerDraft[]) => void | false;
    readPrompt: () => string;
    /** The saved preset a scheduled new session makes its computer from. */
    presetPlacement?: NewSessionAutomationPreset['placement'];
    openEditor: (rows: readonly NewSessionAutomationTriggerDraft[]) => NewSessionAutomationIncomplete | null | false;
}>;

export type NewSessionAutomationSubmit = Readonly<{
    label: string;
    disabled: boolean;
    pending: boolean;
    submit: (input?: Readonly<{ textOverride?: string; hasStagedAttachments: boolean }>) => Promise<void>;
}>;

type SavedRevision = Readonly<{ definitionId: string; revision: WorkflowDefinitionCreateResultV1['revision'] }>;

/**
 * Creates the Workflow and its schedule. When an earlier press saved the Workflow but not the
 * schedule and the draft changed since, the same Workflow takes the new content, as long as
 * nobody else has edited it.
 */
async function createOrContinueWorkflow(
    input: Parameters<typeof createWorkflowDefinition>[0] & Readonly<{ definitionId: string }>,
    ownUpdate: React.MutableRefObject<SavedRevision | null>,
): Promise<WorkflowDefinitionCreateResultV1> {
    try {
        return await createWorkflowDefinition(input);
    } catch (error) {
        // With a recovery the Workflow is current and the Home refused its schedule.
        if (!isWorkflowDefinitionConflictError(error)
            || (error instanceof WorkflowActionError && error.actionFailure?.workflowScheduleRecovery)) throw error;
        const { definitionId, definition, metadata, accountLifetime, signal } = input;
        const account = accountLifetime === undefined ? {} : { accountLifetime };
        const { revision } = await getWorkflowDefinition({ definitionId, ...account, ...(signal ? { signal } : {}) });
        const own = ownUpdate.current?.definitionId === definitionId ? ownUpdate.current.revision : { headerVersion: 1, bodyVersion: 1 };
        if (revision.headerVersion !== own.headerVersion || revision.bodyVersion !== own.bodyVersion) throw error;
        const updated = await updateWorkflowDefinition({ definitionId, definition, metadata, expectedRevision: revision,
            ...account, ...(signal ? { signal } : {}) });
        ownUpdate.current = { definitionId, revision: updated.revision };
        return await createWorkflowDefinition(input);
    }
}

type CreatedAutomation = Readonly<{
    receipt: WorkflowDefinitionCreateResultV1;
    lifetime: ServerAccountScopeLifetime;
    project: WorkflowTriggerProjectV1;
    triggers: NewSessionAutomationDraft['triggers'];
    startsFromYourDevices: boolean;
}>;

export function useNewSessionAutomationCreation(params: Readonly<{
    availability: Availability;
    legacyAutomationRequested?: boolean;
    draft: NewSessionAutomationDraft;
    setDraft: React.Dispatch<React.SetStateAction<NewSessionAutomationDraft>>;
    accountLifetime: ServerAccountScopeLifetime | null;
    buildAuthoringDraft: (automation: NewSessionAutomationDraft) => SessionAuthoringDraft;
    placementUnavailableReason?: string | null;
    /** The saved preset the composer starts on, when it isn't one of the person's machines. */
    preset?: NewSessionAutomationPreset | null;
    /** The chosen machine is one a Run can't start while it's paused. */
    startsFromYourDevices?: boolean;
    /** The preset's own idle rule, when the person had reviewed another one that no scheduled run uses. */
    presetRule?: string | null;
    readComposer: () => NewSessionAutomationComposerCapture | null;
    composerDocument: NewSessionComposerDocument;
    router: Pick<ReturnType<typeof useRouter>, 'push'>;
}>) {
    const { availability, legacyAutomationRequested, draft, setDraft, accountLifetime, buildAuthoringDraft, placementUnavailableReason,
        preset, startsFromYourDevices, presetRule, readComposer, composerDocument, router } = params;
    const { isCurrent: isComposerCurrent, captureSubmissionSnapshot, clearAcceptedSnapshot, scopeSignal } = composerDocument;
    const buildSeed = React.useCallback((automation: NewSessionAutomationDraft, snapshot: NewSessionAutomationComposerCapture | null) => {
        if (placementUnavailableReason) {
            return { kind: 'incomplete', reason: 'organization_unavailable', message: placementUnavailableReason } as const;
        }
        return buildNewSessionAutomationHandoffSeed({
            draftId: automation.pendingAutomationId ?? randomUUID(),
            authoring: buildAuthoringDraft(automation),
            automation,
            preset,
            ...(snapshot === null ? {} : { composer: snapshot }),
        });
    }, [buildAuthoringDraft, placementUnavailableReason, preset]);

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

    const [pending, setPending] = React.useState(false);
    const inFlight = React.useRef(false);
    const openEditor = React.useCallback<NewSessionAutomationControls['openEditor']>((triggers) => {
        if (inFlight.current) return false;
        return handoff({ ...draft, triggers, enabled: true });
    }, [draft, handoff]);
    const replaceTriggers = React.useCallback<NonNullable<NewSessionAutomationControls['replaceTriggers']>>((triggers) => {
        if (inFlight.current) return false;
        setDraft((current) => triggers.length === 0 ? DEFAULT_NEW_SESSION_AUTOMATION_DRAFT : {
            ...current, triggers, enabled: true, creationMode: 'composer',
            pendingAutomationId: current.pendingAutomationId ?? triggers[0]?.clientId ?? null,
        });
    }, [setDraft]);
    const readPrompt = React.useCallback(() => readComposer()?.text ?? '', [readComposer]);
    const controls: NewSessionAutomationControls = React.useMemo(() => ({
        availability, triggers: draft.triggers, readPrompt, openEditor,
        ...(preset ? { presetPlacement: preset.placement } : {}),
        ...(!pending && (availability === 'available' || draft.creationMode === 'composer') ? { replaceTriggers } : {}),
    }), [availability, draft.creationMode, draft.triggers, openEditor, pending, preset, readPrompt, replaceTriggers]);

    // Read from the same draft Create builds, so the composer says what's missing before the press.
    const composerAutomation = draft.creationMode === 'composer' && draft.triggers.length > 0;
    const legacyAutomationHandedOff = React.useRef(false);
    const legacyAutomationEntry = !legacyAutomationHandedOff.current && legacyAutomationRequested !== undefined
        && (legacyAutomationRequested || (draft.enabled && draft.creationMode !== 'composer'));
    const missing = React.useMemo(() => composerAutomation || legacyAutomationEntry
        ? readNewSessionAutomationPrerequisite(buildAuthoringDraft(draft), preset) : null,
    [buildAuthoringDraft, composerAutomation, legacyAutomationEntry, draft, preset]);
    // Who would start it while the person is away, read as the trigger page reads it, so what is missing is said before the press.
    const unsaved = React.useMemo(() => composerAutomation && preset && missing === null ? buildSeed(draft, null) : null,
        [buildSeed, composerAutomation, draft, missing, preset]);
    const custody = useTriggerPresetCustody({ accountLifetime, target: unsaved?.kind === 'ready' && unsaved.project ? toWorkflowTriggerProject(unsaved.project) : null,
        ...(unsaved?.kind === 'ready' ? { definition: unsaved.draft } : {}) });
    const unattended = custody?.action || custody?.cannotStart ? custody : null;
    const [created, setCreated] = React.useState<CreatedAutomation | null>(null);
    const [savedWithoutSchedule, setSavedWithoutSchedule] = React.useState<Readonly<{
        definitionId: WorkflowDefinitionCreateResultV1['definitionId'];
        lifetime: ServerAccountScopeLifetime;
    }> | null>(null);
    const [failure, setFailure] = React.useState<string | null>(null);
    React.useEffect(() => {
        if (!legacyAutomationEntry || legacyAutomationHandedOff.current || missing !== null) return;
        const result = handoff({ ...draft, enabled: true });
        if (result !== null) {
            if (result.reason === 'organization_unavailable') setFailure(result.message);
            if (result.reason === 'selection_unrepresentable') setFailure(t('workflows.triggers.composerSentence.editorCannotOpen'));
            return;
        }
        legacyAutomationHandedOff.current = true;
        setFailure(null);
        setDraft(current => ({ ...current, enabled: false }));
    }, [draft, handoff, legacyAutomationEntry, missing, setDraft]);
    const lastAcceptedId = React.useRef<string | null>(null);
    const ownUpdate = React.useRef<SavedRevision | null>(null);
    const submit = React.useCallback<NewSessionAutomationSubmit['submit']>(async (input) => {
        const definitionId = draft.pendingAutomationId;
        if (inFlight.current || !definitionId || lastAcceptedId.current === definitionId || missing !== null || unattended !== null
            || availability !== 'available' || !accountLifetime?.isCurrent() || !isComposerCurrent()) return;
        setCreated(null);
        setFailure(null);
        const snapshot = captureSubmissionSnapshot(input?.textOverride);
        if (!snapshot) {
            setFailure(t('workflows.triggers.composerSentence.editorCannotOpen'));
            return;
        }
        if (input?.hasStagedAttachments || snapshot.attachments.some((attachment) => attachment.content !== undefined)) {
            setFailure(t('workflows.issue.unsupported_persisted_attachment'));
            return;
        }
        const seed = buildSeed(draft, snapshot);
        if (seed.kind === 'incomplete' || seed.project === null) {
            setFailure(seed.kind === 'incomplete' && seed.reason === 'organization_unavailable'
                ? seed.message : t('workflows.triggers.composerSentence.editorCannotOpen'));
            return;
        }
        // A managed birth chooses its own directory. The Run still needs its Machine routing anchor.
        const project = toWorkflowTriggerProject(seed.project);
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
        const now = Date.now();
        if (triggers.some(({ trigger }) => hasElapsedOnceSchedule(trigger, now))) {
            setFailure(t('sessionsList.reminders.futureTimeRequired'));
            return;
        }
        inFlight.current = true;
        setPending(true);
        try {
            const receipt = await createOrContinueWorkflow({
                definitionId,
                definition: validation.normalizedDefinition,
                metadata: { title: seed.name || shortenAutomationDefinitionName(snapshot.text.trim().split('\n')[0] ?? '') || t('workflows.page.untitled'),
                    ...(seed.description === null ? {} : { description: seed.description }) },
                schedule: { project, triggers },
                accountLifetime,
                signal: scopeSignal,
            }, ownUpdate);
            // Creating a schedule doesn't have its start held; the trigger save does.
            if (preset?.record?.contentEncryptionMode === 'e2ee') {
                try {
                    const sets = await listWorkflowTriggerSets({ workflow: receipt.definitionId }, { accountLifetime, signal: scopeSignal });
                    await Promise.all(sets.map(async set => {
                        const written = await saveUnheldTriggerSet(set, accountLifetime);
                        if (written) publishWorkflowTriggerPostWriteFailure(written);
                    }));
                } catch (error) {
                    if (accountLifetime.isCurrent() && isComposerCurrent()) setSavedWithoutSchedule({ definitionId: receipt.definitionId, lifetime: accountLifetime });
                    throw error;
                }
            }
            lastAcceptedId.current = receipt.definitionId;
            if (!accountLifetime.isCurrent() || !isComposerCurrent()) return;
            clearAcceptedSnapshot(snapshot);
            setDraft((current) => current.pendingAutomationId === definitionId ? DEFAULT_NEW_SESSION_AUTOMATION_DRAFT : current);
            setSavedWithoutSchedule(null);
            setCreated({ receipt, lifetime: accountLifetime, project, triggers: seed.triggers, startsFromYourDevices: startsFromYourDevices === true });
        } catch (error) {
            if (accountLifetime.isCurrent() && isComposerCurrent()) {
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
    }, [accountLifetime, availability, buildSeed, captureSubmissionSnapshot, clearAcceptedSnapshot, draft, isComposerCurrent, missing, preset, scopeSignal, setDraft, startsFromYourDevices, unattended]);
    const submitLabel = composerAutomation ? t('workflows.triggers.composerSentence.createAutomation') : '';
    const submitDisabled = missing !== null || unattended !== null || availability !== 'available' || !accountLifetime?.isCurrent();
    const automationSubmit = React.useMemo<NewSessionAutomationSubmit | undefined>(() => composerAutomation
        ? { label: submitLabel, disabled: submitDisabled, pending, submit } : undefined,
    [composerAutomation, submitLabel, submitDisabled, pending, submit]);
    const confirmation = created?.lifetime === accountLifetime && accountLifetime?.isCurrent() ? created : null;
    const recovery = savedWithoutSchedule?.lifetime === accountLifetime
        && savedWithoutSchedule.definitionId === draft.pendingAutomationId && accountLifetime?.isCurrent()
        ? savedWithoutSchedule : null;
    const { runNow, pendingRunId, isPending, retainedRequest } = useWorkflowRunNowController(accountLifetime, confirmation?.receipt.definitionId);
    const openCreated = React.useCallback(() => {
        const definitionId = confirmation?.receipt.definitionId ?? recovery?.definitionId;
        if (!definitionId || !accountLifetime?.isCurrent()) return;
        navigateWithBlurOnWeb(() => router.push(createWorkflowDefinitionRoute(
            definitionId, accountLifetime.scope.serverId,
        )));
    }, [accountLifetime, confirmation, recovery, router]);
    const runCreated = React.useCallback(async () => {
        if (!confirmation?.lifetime.isCurrent()) return;
        const { receipt, lifetime, project } = confirmation;
        const result = await runNow({
            source: { kind: 'saved', definitionId: receipt.definitionId, revision: receipt.revision },
            reviewedDefinition: receipt.definition, project, metadata: { title: receipt.metadata.title },
            isInvocationCurrent: lifetime.isCurrent,
        });
        if (result && lifetime.isCurrent()) navigateWithBlurOnWeb(() => router.push(createWorkflowRunRoute(result.run.id, lifetime.scope.serverId)));
    }, [confirmation, router, runNow]);
    const status = React.useMemo(() => confirmation
        // "It runs every day at 9:00 AM": the schedule continues the sentence, so it loses its row capital.
        ? { kind: 'created' as const, when: lowerTriggerSentenceStart(formatTriggerSetSummary(
            confirmation.triggers.map(({ definition }) => definition), { form: 'clause' })),
            ...(confirmation.startsFromYourDevices ? { startsFromYourDevices: true as const } : {}) }
        : recovery && failure ? { kind: 'failed' as const, message: failure, savedDefinition: true }
            : missing && missing !== 'preset_loading' ? { kind: 'needs' as const, missing }
                : unattended ? { kind: 'unattended' as const, custody: unattended }
                : (composerAutomation || legacyAutomationEntry) && failure ? { kind: 'failed' as const, message: failure }
                    : composerAutomation && !missing && startsFromYourDevices ? { kind: 'startsFromYourDevices' as const }
                    : composerAutomation && !missing && presetRule ? { kind: 'presetRule' as const, message: presetRule } : null,
    [composerAutomation, confirmation, failure, legacyAutomationEntry, missing, presetRule, recovery, startsFromYourDevices, unattended]);
    const dismissStatus = React.useCallback(() => { setCreated(null); setSavedWithoutSchedule(null); setFailure(null); }, []);
    return { controls, handoff, automationSubmit, status, openCreated, runCreated, runPending: pendingRunId !== null && isPending(pendingRunId),
        runRejoin: retainedRequest?.unresolved === true,
        dismissStatus };
}
