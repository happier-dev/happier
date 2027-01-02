import {
    PluginUiNewSessionSeedV1Schema,
    CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1,
    type PluginUiNewSessionSeedV1,
    type SessionNewSessionSeedOutcome,
} from '@happier-dev/protocol/plugins/ui';
import { MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1, PortableComposerAttachmentV1Schema, type PortableComposerAttachmentV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import type { BrowserBridgeTabReferenceV1 } from '@happier-dev/protocol/actions/browserBridgeActions';
import { buildSessionInputForgeEvidenceAttachmentValuesV1, SESSION_INPUT_FORGE_EVIDENCE_ATTACHMENT_IDENTITY_V1 }
    from '@happier-dev/protocol/sessions/messages/sessionInputForgeEvidenceAttachmentV1';
import { pluginSkillIdV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import type { SessionRecordRefV1 } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { internalTaskAddressFromRefV1, TriageEntryRefV1Schema } from '@happier-dev/protocol/tasks/entryRefV1';
import { DESIGN_AUTOMATIC_BUILD_INTENT, DESIGN_MIX_ATTACHMENT_ID, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';

import { randomUUID } from '@/platform/randomUUID';
import { t } from '@/text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { seedNewSessionDraftV1, type NewSessionDraftBotTemplateV1, type NewSessionTeamModelSeed } from './newSessionDraftSeed';
import type { NewSessionComposerAttachmentSeedV1, NewSessionDraft } from '@/sync/domains/state/persistence';
import { admitComposerDraftItems, type AdmittedComposerDraftItems, type ComposerDraftAppendContent } from '@/components/sessions/composer/admitComposerDraftItems';
import { writeNewSessionAttachmentDrafts } from './attachments/newSessionAttachmentDraftStore';
import { resolveNewSessionDraftAttachmentFlowId } from './attachments/newSessionDraftAttachmentFlowId';
import { includeSkillInNewSessionDraft } from './newSessionDraftSkill';
import { bindNewSessionDraftRecord, readNewSessionDraftFromRepository, readNewSessionDraftProjectionFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { listNewSessionDraftProjections } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

/**
 * The Session-owned settlement behind the semantic `openNewSession` method.
 *
 * It deliberately settles with nothing but an acknowledgement. Handing the
 * caller a draft back is what no-invoke input selection is for; here the
 * screen's own canonical snapshot owns every subsequent edit and the send, and a
 * copy in the caller's hands would be the second competing draft this
 * operation exists to avoid.
 *
 * It creates no Session, dispatches nothing, and holds no Action handle.
 */
export type { SessionNewSessionSeedOutcome } from '@happier-dev/protocol/plugins/ui';

/** Parses the plugin-authored seed at its one boundary. */
export function readPluginNewSessionSeedV1(value: unknown): PluginUiNewSessionSeedV1 | null {
    const parsed = PluginUiNewSessionSeedV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

type NewSessionCheckoutIntentSettlement =
    | Readonly<{ kind: 'routed'; worktree?: 'new' }>
    | Readonly<{
        kind: 'unavailable';
        reason: 'prepared_review_workspace_unavailable';
    }>;

/**
 * The router already owns the only generic handoff for a checkout question.
 * A New Session seed does not know a worktree name or base ref, so it cannot
 * truthfully manufacture `checkoutCreationDraft`; `worktree=new` opens the
 * existing picker, whose mounted owner collects those concrete facts.
 *
 * A prepared review workspace is settled earlier, by the mounted Host API
 * handler that executes the caller's exact selected source operation and
 * rewrites the seed to `reuseWorkspace` plus the materialized directory. A
 * `preparedReviewWorkspace` intent reaching this router therefore bypassed
 * that settlement and carries no prepared directory; accepting it would
 * launch an unprepared flow, so it is refused here before any handoff or
 * navigation write.
 */
function settleNewSessionCheckoutIntent(
    checkoutIntent: PluginUiNewSessionSeedV1['checkoutIntent'],
): NewSessionCheckoutIntentSettlement {
    switch (checkoutIntent) {
        case undefined:
        case 'none':
        case 'reuseWorkspace':
            return { kind: 'routed' };
        case 'createWorktree':
        case 'ask':
            return { kind: 'routed', worktree: 'new' };
        case 'preparedReviewWorkspace':
            return {
                kind: 'unavailable',
                reason: 'prepared_review_workspace_unavailable',
            };
    }
    const unhandledIntent: never = checkoutIntent;
    return unhandledIntent;
}

function readIsCurrent(isCurrent: () => boolean): boolean {
    try {
        return isCurrent();
    } catch {
        return false;
    }
}

function readNativeTaskDraftAddress(action: PluginUiNewSessionSeedV1['postCreateAction'], accountId: string) {
    if (action?.action.pluginId !== TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1) return null;
    const ref = TriageEntryRefV1Schema.safeParse(action.input.entryRef);
    return ref.success ? internalTaskAddressFromRefV1(ref.data, accountId) : null;
}

function findLatestTaskDraftId(scope: ServerAccountScope, task: NonNullable<ReturnType<typeof readNativeTaskDraftAddress>>): string | undefined {
    return listNewSessionDraftProjections(scope).find(({ draftId, localSupplement }) => {
        if (!localSupplement.newSessionLocalState?.postCreateAction) return false;
        const draft = readNewSessionDraftProjectionFromRepository({ scope, draftId, listedOnly: true })?.draft;
        // The link intent retains the original Task even if the person adds other Task chips.
        const postCreateAction = draft?.postCreateAction;
        if (!postCreateAction || !('intent' in postCreateAction)) return false;
        const candidate = readNativeTaskDraftAddress(postCreateAction.intent, scope.accountId);
        return candidate?.ownerAccountId === task.ownerAccountId && candidate.taskId === task.taskId;
    })?.draftId;
}

export function seedAndOpenNewSession(params: Readonly<{
    seed: unknown;
    /**
     * The plugin whose surface asked for the seed. It is the caller identity
     * the composer mount qualifies a seeded attachment's local id against —
     * the same qualification a live `attachment.add` from that plugin gets —
     * so a seed with attachments, skills or a post-create Action requires this identity.
     */
    pluginId?: string;
    /** Host-stamped source contribution for the seeded Action's caller context. */
    contributionLocalId?: string;
    /** Internal same-setup projection, never part of plugin-authored wire input. */
    configurationDraft?: NewSessionDraft;
    prefillPromptAsContext?: true;
    /** Host-resolved source intent. The mounted draft owns entitlement. */
    teamModelSeed?: NewSessionTeamModelSeed;
    /** The template release a first-party surface makes this Bot draft from; never part of the public seed. */
    botTemplate?: NewSessionDraftBotTemplateV1;
    workSuggestion?: NewSessionDraft['workSuggestion'];
    /** Host-owned reference for Send, outside the public seed. */
    recordAssociation?: SessionRecordRefV1;
    reviewHandover?: NewSessionDraft['reviewHandover'];
    /** Host-owned prepared media, never plugin-authored seed data or a window event payload. */
    media?: ComposerDraftAppendContent | AdmittedComposerDraftItems;
    /** Host-authored Instructions before Send, separate from the first message. */
    instructionsDraft?: NonNullable<NewSessionDraft['instructionsDraft']>;
    /** A Machine-initiated tab handoff. Keep the executable reference local to the draft. */
    browserTabAttachment?: Readonly<{ tab: BrowserBridgeTabReferenceV1; chip: PortableComposerAttachmentV1 }>;
    admitOrigin?: (origin: NonNullable<PluginUiNewSessionSeedV1['origin']>) => boolean;
    scope: ServerAccountScope;
    signal?: AbortSignal;
    isCurrent: () => boolean;
    navigateToNewSession: (input: Readonly<{
        dataId: string | null;
        draftId: string;
        worktree?: 'new';
        spawnServerId?: string;
        machineId?: string;
        directory?: string;
    }>) => void;
    createDraftId?: () => string;
    reuseDraftId?: string;
    seedDraft?: typeof seedNewSessionDraftV1;
}>): SessionNewSessionSeedOutcome {
    const seed = readPluginNewSessionSeedV1(params.seed);
    if (!seed) return { kind: 'invalid', reason: 'seed_invalid' };
    // A seed that asks for attachments and names no caller cannot place any of
    // them, and opening the screen anyway would show the reader a New Session
    // that quietly lost every entry they chose. It is refused before anything
    // is written or navigated.
    const pluginId = params.pluginId?.trim();
    if ((seed.attachments?.length ?? 0) > 0 && !pluginId) {
        return { kind: 'invalid', reason: 'seed_attachments_uncredited' };
    }
    const postCreateAction = seed.postCreateAction;
    if (postCreateAction && (!pluginId || params.browserTabAttachment)) return { kind: 'invalid', reason: 'seed_invalid' };
    if (seed.skills && !pluginId) return { kind: 'invalid', reason: 'seed_invalid' };
    if (params.signal?.aborted === true) return { kind: 'unavailable', reason: 'aborted' };
    if (!readIsCurrent(params.isCurrent)) return { kind: 'stale', reason: 'host_retired' };
    if (seed.origin && (seed.origin.accountId !== params.scope.accountId
        || !areServerProfileIdentifiersEquivalent(seed.origin.workspace.serverId, params.scope.serverId)
        || !params.admitOrigin?.(seed.origin))) {
        return { kind: 'unavailable', reason: 'origin_unavailable' };
    }
    const checkoutSettlement = settleNewSessionCheckoutIntent(seed.checkoutIntent);
    if (checkoutSettlement.kind === 'unavailable') return checkoutSettlement;
    const media = !params.media ? null : 'status' in params.media ? params.media : admitComposerDraftItems(params.media);
    if (media?.status === 'invalidOperation') return { kind: 'invalid', reason: 'seed_invalid' };

    const task = params.reuseDraftId === undefined && pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1
        && seed.taskComposer !== undefined && seed.prompt === undefined
        ? readNativeTaskDraftAddress(postCreateAction, params.scope.accountId)
        : null;
    const taskDraftId = task ? findLatestTaskDraftId(params.scope, task) : undefined;
    const draftId = params.reuseDraftId ?? taskDraftId ?? (params.createDraftId ?? randomUUID)();
    const openDraft = (): SessionNewSessionSeedOutcome => {
        const { worktree, placement } = taskDraftId === undefined
            ? { worktree: checkoutSettlement.worktree, placement: seed.placement }
            : {};
        try {
            params.navigateToNewSession({
                dataId: null,
                draftId,
                ...(worktree === undefined ? {} : { worktree }),
                // Embedded entry points apply fallback placement only when the navigation entry has none.
                ...(placement?.kind !== 'exactTarget' ? {} : {
                    spawnServerId: placement.serverId, machineId: placement.machineId,
                }),
            });
            return { kind: 'opened', dataId: null, draftId };
        } catch {
            // The durable draft remains owned by its identity. A later retry or a
            // remount can still recover the exact seed without a destructive
            // render-time handoff.
            return { kind: 'unavailable', reason: 'navigation_unavailable' };
        }
    };
    const recordAssociation = params.reviewHandover ? undefined : params.recordAssociation;
    if (taskDraftId !== undefined || (params.reuseDraftId && readNewSessionDraftFromRepository({ scope: params.scope, draftId }))) {
        if (recordAssociation) bindNewSessionDraftRecord({ scope: params.scope, draftId, record: recordAssociation });
        return openDraft();
    }

    let designSelection: PortableComposerAttachmentV1 | undefined;
    const attachmentSeeds: readonly NewSessionComposerAttachmentSeedV1[] = [
        ...(seed.forgeEvidence ? buildSessionInputForgeEvidenceAttachmentValuesV1(seed.forgeEvidence).map(value => ({
            instanceId: randomUUID(),
            pluginId: SESSION_INPUT_FORGE_EVIDENCE_ATTACHMENT_IDENTITY_V1.pluginId,
            attachmentLocalId: SESSION_INPUT_FORGE_EVIDENCE_ATTACHMENT_IDENTITY_V1.localId,
            value,
        })) : []),
        ...(seed.attachments ?? []).flatMap(({ attachmentLocalId, value }) => {
            const instanceId = randomUUID();
            const payload = value.value;
            // Design's two Build openers use this intent. The mounted composer validates the value.
            if (pluginId === DESIGN_PLUGIN_ID && attachmentLocalId === DESIGN_MIX_ATTACHMENT_ID
                && payload && typeof payload === 'object' && 'intent' in payload
                && payload.intent === DESIGN_AUTOMATIC_BUILD_INTENT) {
                const portable = PortableComposerAttachmentV1Schema.safeParse({
                    v: 1, instanceId, attachment: { pluginId, localId: attachmentLocalId },
                    ...value, presentation: { ...value.presentation, typeLabel: t('plugins.design.text.designSelection') },
                });
                if (portable.success) {
                    designSelection = portable.data;
                    return [];
                }
            }
            return [{ instanceId, pluginId: pluginId ?? '', attachmentLocalId, value }];
        }),
        ...(seed.currentUiContext ? [{
            instanceId: randomUUID(),
            pluginId: CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1.pluginId,
            attachmentLocalId: CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1.localId,
            value: {
                key: CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1.localId,
                value: seed.currentUiContext,
                // Only the badge label is bounded; the typed snapshot keeps the complete title.
                presentation: { label: Array.from(seed.currentUiContext.navigation.title ?? t('common.currentPage'))
                    .slice(0, MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1).join('').trimEnd() },
            },
        }] : []),
    ];
    const hostAttachments = [
        ...(params.browserTabAttachment ? [params.browserTabAttachment.chip] : []),
        ...(designSelection ? [designSelection] : []),
    ];
    const prompt = seed.prompt ?? (seed.taskComposer === 'instructions' ? t('newSession.taskInstructionsDefault') : undefined);
    const seededDraftId = (params.seedDraft ?? seedNewSessionDraftV1)({
        seed: {
            ...(seed.actionDefault === undefined ? {} : { actionDefault: seed.actionDefault }),
            ...(seed.creationReview === undefined ? {} : { creationReview: seed.creationReview }),
            ...(seed.taskComposer === undefined ? {} : { taskComposer: true as const }),
            ...(postCreateAction && pluginId ? {
                postCreateAction: {
                    intent: postCreateAction,
                    pluginId,
                    ...(params.contributionLocalId === undefined ? {} : { contributionLocalId: params.contributionLocalId }),
                    authoringScope: params.scope,
                },
            } : {}),
            ...(params.browserTabAttachment ? { postCreateAction: {
                browserTab: params.browserTabAttachment.tab,
                attachmentInstanceId: params.browserTabAttachment.chip.instanceId,
                authoringScope: params.scope,
            } } : {}),
            ...(params.botTemplate ? { botTemplate: params.botTemplate } : {}),
            ...(params.workSuggestion ? { workSuggestion: params.workSuggestion } : {}),
            ...(seed.sessionName === undefined ? {} : { sessionName: seed.sessionName }),
            ...(params.instructionsDraft ? { instructionsDraft: params.instructionsDraft } : {}),
            ...(seed.initialSessionFacts === undefined ? {} : { initialSessionFacts: seed.initialSessionFacts }),
            ...(seed.promptStack === undefined ? {} : { promptStack: seed.promptStack }),
            ...(prompt === undefined ? {} : { prompt: { text: prompt, mode: 'replace' as const } }),
            ...(seed.profileId === undefined ? {} : { profileId: seed.profileId }),
            ...(seed.crewId === undefined ? {} : { crewId: seed.crewId }),
            ...(params.teamModelSeed ?? (seed.agentTarget === undefined ? {} : { agentTarget: seed.agentTarget })),
            ...(seed.permissionMode === undefined ? {} : { permissionMode: seed.permissionMode }),
            ...(seed.checkoutIntent === undefined ? {} : { checkoutIntent: seed.checkoutIntent }),
            ...(seed.placement === undefined ? {} : { placement: seed.placement }),
            ...(seed.directoryIntent === undefined ? {} : { directoryIntent: seed.directoryIntent }),
            ...(seed.projectQuery === undefined ? {} : { projectQuery: seed.projectQuery }),
            ...(seed.origin === undefined ? {} : { origin: seed.origin }),
        },
        scope: params.scope,
        ...(params.configurationDraft ? { configurationDraft: params.configurationDraft } : {}),
        createDraftId: () => draftId,
        reviewHandover: params.reviewHandover,
        recordAssociation,
        attachmentSeeds,
        ...(params.prefillPromptAsContext ? { prefillPromptAsContext: true } : {}),
        ...(hostAttachments.length > 0 ? { hostAttachments } : {}),
        ...(media ? { composerItems: media.items } : {}),
    });
    if (seededDraftId === null) {
        return { kind: 'invalid', reason: 'seed_empty' };
    }
    for (const localId of pluginId ? seed.skills ?? [] : []) {
        includeSkillInNewSessionDraft({ scope: params.scope, draftId: seededDraftId, skillId: pluginSkillIdV1({ pluginId: pluginId!, localId }) });
    }
    if (media) {
        writeNewSessionAttachmentDrafts(resolveNewSessionDraftAttachmentFlowId(draftId), media.drafts, params.scope);
    }
    return openDraft();
}
