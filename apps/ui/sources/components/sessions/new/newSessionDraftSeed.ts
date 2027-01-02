import type { BotTemplateSetupSelectionsV1 } from '@happier-dev/protocol/bots/templates/templateSetupSelectionsV1';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import type { BotTemplateReleaseSourceV2 } from '@happier-dev/protocol/bots/templates/botTemplateAddressV1';
import type { ComposerAttachmentAuthorValueV1, PortableComposerAttachmentV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import type { SessionModelSelectionV2 } from '@happier-dev/protocol/providers/selection/v2';
import type { HappierSceneId } from '@happier-dev/plugin-ui/presentation';
import type {
    PluginUiNewSessionPlacementV1,
    PluginUiSessionCheckoutIntentV1,
    PluginUiSessionPlacementProjectQueryV1,
    PluginUiNewSessionSeedOriginV1,
} from '@happier-dev/protocol/plugins/ui';

import { CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/protocol/plugins/ui/currentUiContext';

import { DEFAULT_AGENT_ID } from '@/agents/catalog/catalog';
import { withNewBotDraftFaceSeed } from '@/components/sessions/bots/newBotDraftFace';
import { writeNewSessionDraftToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { planComposerAttachmentAppend, type ComposerAttachmentInsertionItem } from '@/components/sessions/composer/composerAttachmentAppend';
import { createNewSessionComposerDocumentOwner } from '@/components/sessions/composer/newSessionComposerDocumentOwner';
import { composerReferencesFromStructuredMentions, composerStructuredMentionsFromReferences } from '@/components/sessions/composer/composerScopeAdapters';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type {
    NewSessionComposerAttachmentSeedV1,
    NewSessionDraft,
} from '@/sync/domains/state/persistence';

/**
 * The ONE way anything outside the New Session screen puts something into that
 * screen's draft before opening it.
 *
 * The screen's persisted scoped draft is already the surface that survives the
 * navigation: it carries the composer text, the selected profile, the machine,
 * the directory and the canonical contentless composer attachments. Seeding is
 * therefore a merge into that draft, not a second parallel draft that the real
 * composer would then have to reconcile with — after this write the screen's own
 * canonical snapshot owns every subsequent edit and the send.
 *
 * A seed declares only what it means to set. An ABSENT member is "not seeded"
 * and leaves the reader's existing value alone; it never reads as "seeded
 * empty", because a caller that only wants to add a prompt must not silently
 * clear a directory the reader had already picked.
 *
 * Plugin composer attachments are deliberately not authored here. The
 * persisted draft carries finished `ComposerAttachmentDraftV1` records —
 * host-minted instance id, host-qualified contribution identity, host-resolved
 * type label — and only a mounted composer target resolves those. A seeder that
 * wrote them would be a second, unauthoritative attachment owner. A seed
 * therefore carries the author-shaped REQUEST, which the existing
 * Account+draft keyed attachment owner holds until the real composer mounts
 * and applies it through the one attachment authority. Core host attachments
 * arrive already admitted, using the same portable Composer records.
 */

export type NewSessionDraftPromptSeedV1 = Readonly<{
    text: string;
    /**
     * `append` is what a caller that may fire repeatedly needs — a second
     * transcript selection joins the first rather than erasing it. `replace` is
     * what a caller resolving one authoritative prompt needs.
     */
    mode: 'replace' | 'append';
}>;

export type NewSessionDraftPlacementSeedV1 = PluginUiNewSessionPlacementV1;

export type NewSessionTeamModelSeed = Readonly<{
    agentTarget: NonNullable<NewSessionDraft['agentTarget']>;
    modelSelection: SessionModelSelectionV2 & {
        ref: Extract<SessionModelSelectionV2['ref'], { source: 'team_resource' }>;
    };
}>;

/**
 * One author-shaped composer attachment request, exactly as a live
 * `attachment.add` carries it. The seeding plugin is recorded beside it because
 * the mount qualifies the local id against that plugin, the same way the live
 * transaction path does.
 */
export type NewSessionDraftAttachmentSeedV1 = Readonly<{
    attachmentLocalId: string;
    value: ComposerAttachmentAuthorValueV1;
}>;

/** Host-authored first-screen copy; the draft's existing local supplement owns it. */
export type NewSessionDraftIntroV1 = Readonly<{
    title: string;
    body: string;
    scene: HappierSceneId;
    suggestions: readonly string[];
}>;

/** What an opener brought along: a copied Session's setup or a chosen start, before the person changed anything. */
export type NewSessionDraftOpenedSetupV1 = Readonly<Pick<NewSessionDraft, 'agentTarget' | 'modelSelection' | 'permissionMode'
    | 'approvalProfileId' | 'acpSessionModeId' | 'sessionConfigOptionOverrides' | 'selectedMachineId' | 'selectedPath'>>;

export type NewSessionDraftBotTemplateV1 = Readonly<{
    source: BotTemplateReleaseSourceV2;
    version: string;
    revision?: ArtifactRevisionV1;
    setup?: BotTemplateSetupSelectionsV1;
    instructions?: string;
}>;

export type NewSessionDraftSeedV1 = Readonly<{
    intro?: NewSessionDraftIntroV1;
    botTemplate?: NewSessionDraftBotTemplateV1;
    instructionsDraft?: NonNullable<NewSessionDraft['instructionsDraft']>;
    actionDefault?: NewSessionDraft['actionDefault'];
    creationReview?: NewSessionDraft['creationReview'];
    taskComposer?: NewSessionDraft['taskComposer'];
    postCreateAction?: NewSessionDraft['postCreateAction'];
    workSuggestion?: NewSessionDraft['workSuggestion'];
    sessionName?: NewSessionDraft['sessionName'];
    initialSessionFacts?: NewSessionDraft['initialSessionFacts'];
    promptStack?: NewSessionDraft['promptStack'];
    origin?: PluginUiNewSessionSeedOriginV1;
    spaceMembership?: NewSessionDraft['spaceMembership'];
    prompt?: NewSessionDraftPromptSeedV1;
    profileId?: string;
    crewId?: string;
    agentTarget?: NonNullable<NewSessionDraft['agentTarget']>;
    modelSelection?: NewSessionTeamModelSeed['modelSelection'];
    permissionMode?: NewSessionDraft['permissionMode'];
    /**
     * A reader question only. A concrete `checkoutCreationDraft` needs a
     * user-selected name and base ref, so it remains solely in the mounted New
     * Session checkout picker.
     */
    checkoutIntent?: PluginUiSessionCheckoutIntentV1;
    placement?: NewSessionDraftPlacementSeedV1;
    directoryIntent?: SessionDirectoryIntentV1;
    /** Unresolved placement choices remain owned by this draft until selected. */
    projectQuery?: PluginUiSessionPlacementProjectQueryV1;
    attachments?: readonly NewSessionDraftAttachmentSeedV1[];
}>;

function normalizedNonEmpty(value: string | undefined): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function joinDraftInput(existingInput: string, promptText: string): string {
    if (existingInput.trim().length === 0) return promptText;
    return `${existingInput.trimEnd()}\n\n${promptText.trimStart()}`;
}

/**
 * Whether this seed asks for any change at all.
 *
 * A seed that declares nothing must not be written: the write would stamp
 * `updatedAt` and force `entryIntent` on a draft the reader is still editing.
 */
export function newSessionDraftSeedDeclaresChangeV1(seed: NewSessionDraftSeedV1): boolean {
    return seed.intro !== undefined
        || seed.botTemplate !== undefined
        || seed.instructionsDraft !== undefined
        || seed.actionDefault !== undefined
        || seed.creationReview !== undefined
        || seed.taskComposer !== undefined
        || seed.postCreateAction !== undefined
        || seed.workSuggestion !== undefined
        || seed.sessionName !== undefined
        || seed.spaceMembership !== undefined
        || seed.initialSessionFacts !== undefined
        || seed.promptStack !== undefined
        || normalizedNonEmpty(seed.prompt?.text) !== null
        || normalizedNonEmpty(seed.profileId) !== null
        || seed.crewId !== undefined
        || seed.agentTarget !== undefined
        || seed.modelSelection !== undefined
        || seed.permissionMode !== undefined
        // An explicit checkout question opens the established picker route. It
        // is not persisted into this draft because it is not yet a concrete
        // worktree selection, but it is still a whole user-visible request.
        || seed.checkoutIntent !== undefined
        || seed.placement !== undefined
        || seed.directoryIntent !== undefined
        // Candidate placement is a real user-visible request even though it
        // cannot become a persisted selection until the reader picks one.
        || seed.projectQuery !== undefined
        // Attaching a selection and nothing else is a whole intent: "open New
        // Session with these entries on it" carries no prompt of its own, and
        // reading it as an empty seed would refuse the destination outright.
        || (seed.attachments?.length ?? 0) > 0;
}

/**
 * The fresh-draft shape a seed lands on when the scope holds none. It exists
 * once, here, so a second seeding caller cannot declare a different idea of
 * what an empty New Session draft is.
 */
function emptyNewSessionDraft(updatedAt: number): NewSessionDraft {
    return {
        input: '',
        selectedMachineId: null,
        selectedPath: null,
        entryIntent: 'session',
        selectedProfileId: null,
        selectedSecretId: null,
        agentType: DEFAULT_AGENT_ID,
        // The display fallback is not an authored or remembered Agent choice.
        agentTarget: null,
        permissionMode: 'default',
        acpSessionModeId: null,
        updatedAt,
    };
}

export function applyNewSessionDraftSeedV1(input: Readonly<{
    seed: NewSessionDraftSeedV1;
    existingDraft: NewSessionDraft | null;
    updatedAt: number;
}>): NewSessionDraft {
    const base = input.existingDraft ?? emptyNewSessionDraft(input.updatedAt);
    // A seed's prompt keeps its trailing space: it ends where the person continues typing.
    const seededPrompt = input.seed.prompt?.text ?? '';
    const promptText = seededPrompt.trim().length > 0 ? seededPrompt.trimStart() : null;
    const profileId = normalizedNonEmpty(input.seed.profileId);
    const placement = input.seed.placement;
    const exactTarget = placement?.kind === 'exactTarget'
        ? { serverId: placement.serverId, machineId: placement.machineId }
        : null;
    const directory = input.seed.directoryIntent?.kind === 'path' ? input.seed.directoryIntent.path : placement?.directory;
    const origin = input.seed.origin;
    const workspace = origin?.purpose === 'session' ? origin.workspace : undefined;
    const inPlaceWorkspace = workspace?.kind === 'managed' && workspace.serverId === exactTarget?.serverId
        && workspace.controller.machineId === exactTarget.machineId && workspace.rootPath === directory ? workspace : undefined;

    return {
        ...base,
        ...(input.seed.intro === undefined ? {} : { intro: input.seed.intro }),
        ...(input.seed.botTemplate === undefined ? {} : { botTemplate: input.seed.botTemplate }),
        ...(input.seed.instructionsDraft === undefined ? {} : { instructionsDraft: input.seed.instructionsDraft }),
        ...(input.seed.actionDefault === undefined ? {} : { actionDefault: input.seed.actionDefault }),
        ...(input.seed.creationReview === undefined ? {} : { creationReview: input.seed.creationReview }),
        ...(input.seed.taskComposer === undefined ? {} : { taskComposer: input.seed.taskComposer }),
        ...(input.seed.postCreateAction === undefined ? {} : { postCreateAction: input.seed.postCreateAction }),
        ...(input.seed.workSuggestion === undefined ? {} : { workSuggestion: input.seed.workSuggestion }),
        ...(input.seed.sessionName === undefined ? {} : { sessionName: input.seed.sessionName }),
        ...(input.seed.spaceMembership === undefined ? {} : { spaceMembership: input.seed.spaceMembership }),
        ...(input.seed.initialSessionFacts === undefined ? {} : { initialSessionFacts: input.seed.initialSessionFacts }),
        ...(input.seed.promptStack === undefined ? {} : { promptStack: input.seed.promptStack }),
        ...(input.seed.origin === undefined ? {} : { authoringOrigin: input.seed.origin }),
        ...(promptText === null
            ? {}
            : {
                input: input.seed.prompt?.mode === 'append'
                    ? joinDraftInput(base.input, promptText)
                    : promptText,
            }),
        ...(input.seed.crewId === undefined
            ? profileId === null ? {} : { selectedProfileId: profileId }
            : { selectedProfileId: null, authoredAgentChoice: { kind: 'crew' as const, crewId: input.seed.crewId },
                keepRunningAsBot: undefined }),
        ...(input.seed.agentTarget === undefined ? {} : { agentTarget: input.seed.agentTarget }),
        ...(input.seed.modelSelection === undefined ? {} : { modelSelection: input.seed.modelSelection }),
        ...(input.seed.permissionMode === undefined ? {} : {
            permissionMode: input.seed.permissionMode, permissionModeExplicit: true,
        }),
        ...(exactTarget === null
            ? {}
            : {
                targetServerId: exactTarget.serverId,
                selectedMachineId: exactTarget.machineId,
                placementExplicit: true,
                executionTarget: { kind: 'machine' as const, target: exactTarget },
            }),
        ...(inPlaceWorkspace ? { sessionPlacement: { kind: 'in_place' as const, workspace: inPlaceWorkspace } } : {}),
        ...(directory === undefined ? {} : { selectedPath: directory }),
        ...(input.seed.directoryIntent && input.seed.directoryIntent.kind !== 'path' ? { directoryKind: input.seed.directoryIntent.kind }
            : directory === undefined ? {} : { directoryKind: undefined }),
        ...(input.seed.projectQuery === undefined
            ? {}
            : { placementProjectQuery: input.seed.projectQuery, placementCandidates: [] }),
        // A seeded New Session is a Session. An Automation draft left in the
        // scope would otherwise swallow the seed into an Automation definition.
        entryIntent: 'session',
        updatedAt: input.updatedAt,
    };
}

export function seedNewSessionDraftV1(input: Readonly<{
    seed: NewSessionDraftSeedV1;
    scope?: ServerAccountScope | null;
    nowMs?: () => number;
    createDraftId?: () => string;
    writeDraft?: typeof writeNewSessionDraftToRepository;
    /** Host configuration translation; subsequent edits belong only to the repository. */
    configurationDraft?: NewSessionDraft;
    /** A host opener can offer an editable starting prompt before the person writes. */
    prefillPromptAsContext?: true;
    reviewHandover?: NewSessionDraft['reviewHandover'];
    recordAssociation?: NewSessionDraft['recordAssociation'];
    /** Device-local pending Composer requests, retained with the draft across restart. */
    attachmentSeeds?: readonly NewSessionComposerAttachmentSeedV1[];
    /** Host-admitted media references and text, never plugin-authored seed data. */
    composerItems?: readonly ComposerAttachmentInsertionItem[];
    /** Portable content already admitted by the host. */
    hostAttachments?: readonly PortableComposerAttachmentV1[];
}>): string | null {
    // Credited pending attachments are a complete intent even when the public
    // seed has no prompt or placement. Their mounted admission stays separate.
    const hasComposerItems = input.composerItems?.some(item => !('text' in item) || item.text.trim().length > 0) === true;
    const hasComposerContent = hasComposerItems || (input.hostAttachments?.length ?? 0) > 0;
    if ((!newSessionDraftSeedDeclaresChangeV1(input.seed) && (input.attachmentSeeds?.length ?? 0) === 0 && !hasComposerContent) || !input.scope) return null;
    const scope = input.scope;
    const draftId = (input.createDraftId ?? randomUUID)();
    const draft = applyNewSessionDraftSeedV1({
        seed: input.seed,
        existingDraft: input.configurationDraft ?? null,
        updatedAt: input.nowMs?.() ?? Date.now(),
    });
    // A prompt, attachments and composer media are real content. Everything else an opener declares
    // (Machine, folder, checkout, Project, Agent, copied setup, Bot identity, the page it opened from) is context: the repository keeps it locally
    // until the person writes, and its authored-content rule decides when the draft is kept.
    const seedsContent = (!input.prefillPromptAsContext && normalizedNonEmpty(input.seed.prompt?.text) !== null)
        || input.attachmentSeeds?.some(seed => seed.pluginId !== CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1.pluginId
            || seed.attachmentLocalId !== CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1.localId) === true
        || hasComposerContent;
    (input.writeDraft ?? writeNewSessionDraftToRepository)({
        scope,
        draftId,
        materializationIntent: seedsContent ? 'seeded' : 'seededContext',
        draft: {
            ...draft,
            ...(input.reviewHandover ? { reviewHandover: input.reviewHandover } : {}),
            recordAssociation: input.recordAssociation,
            // The face the composer resolves, so its first autosave changes nothing.
            ...(draft.initialSessionFacts ? { initialSessionFacts: withNewBotDraftFaceSeed(draft.initialSessionFacts, draftId) } : {}),
            openedSetup: {
                agentTarget: draft.agentTarget, modelSelection: draft.modelSelection, permissionMode: draft.permissionMode,
                approvalProfileId: draft.approvalProfileId, acpSessionModeId: draft.acpSessionModeId,
                sessionConfigOptionOverrides: draft.sessionConfigOptionOverrides,
                selectedMachineId: draft.selectedMachineId, selectedPath: draft.selectedPath,
            },
            ...(input.attachmentSeeds ? { composerAttachmentSeeds: input.attachmentSeeds } : {}),
            ...(input.hostAttachments ? { composerAttachments: input.hostAttachments } : {}),
        },
    });
    if (hasComposerItems) {
        const owner = createNewSessionComposerDocumentOwner({ scope, ref: { kind: 'newSession', instanceId: draftId } });
        const document = owner.read().document;
        const next = planComposerAttachmentAppend({ snapshot: { text: document.text,
            references: composerReferencesFromStructuredMentions({ text: document.text, mentions: document.structuredInputMentions }) },
            items: input.composerItems ?? [] });
        owner.replaceDocument({ ...document, text: next.text,
            structuredInputMentions: composerStructuredMentionsFromReferences({
                references: next.references, existing: document.structuredInputMentions,
            }) });
    }
    return draftId;
}
