import type { PluginUiPageFieldV1 } from '@happier-dev/protocol/plugins/ui/client';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionNewSessionSeedOutcome } from '@happier-dev/protocol/plugins/ui';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { admitProjectAuthoringOrigin } from '@/components/projects/detail/projectRouteState';
import type { NewSessionDraft } from '@/sync/domains/state/persistence';
import type { AdmittedComposerDraftItems, ComposerDraftAppendContent } from '@/components/sessions/composer/admitComposerDraftItems';
import type { NewSessionDraftBotTemplateV1, NewSessionTeamModelSeed } from './newSessionDraftSeed';

type SeedAndOpenNewSessionInput = Parameters<typeof import('./newSessionSeedComposer').seedAndOpenNewSession>[0];
export type SessionAuthoringPresentation = Pick<SeedAndOpenNewSessionInput, 'createDraftId' | 'instructionsDraft' | 'recordAssociation' | 'reviewHandover' | 'prefillPromptAsContext'> & Readonly<{
    /** How the surface opens the seeded draft; without it the ordinary New Session page opens. */
    navigateToNewSession?: SeedAndOpenNewSessionInput['navigateToNewSession'];
    /** The requesting surface can retire while Action admission waits. */
    isCurrent?: () => boolean;
    /** The template release this Bot draft is made from; its Send makes the Bot from it. */
    botTemplate?: NewSessionDraftBotTemplateV1;
    workSuggestion?: NewSessionDraft['workSuggestion'];
    /** The draft is the source Session going on: to the person it is the same Session. */
    continuation?: Readonly<{ waiting?: NonNullable<NewSessionDraft['continuedSession']>['waiting'] }>;
}>;

type NewSessionSeedNavigationInput = Parameters<SeedAndOpenNewSessionInput['navigateToNewSession']>[0];

export function buildNewSessionSeedRoute(input: NewSessionSeedNavigationInput, scope: ServerAccountScope, afterSend?: 'open') {
    const { dataId, draftId, worktree, spawnServerId, machineId, directory } = input;
    return {
        pathname: '/new',
        params: {
            draftId,
            ...(afterSend ? { draftAfterSend: afterSend } : {}),
            draftServerId: scope.serverId,
            draftAccountId: scope.accountId,
            ...(dataId === null ? {} : { dataId }),
            ...(worktree === undefined ? {} : { worktree }),
            ...(spawnServerId === undefined ? {} : { spawnServerId }),
            ...(machineId === undefined ? {} : { machineId }),
            ...(directory === undefined ? {} : { directory }),
        },
    } as const;
}

/** Open an admitted seeded draft whose first screen requires the full New Session page. */
export async function navigateToNewSessionSeedPage(input: NewSessionSeedNavigationInput, scope: ServerAccountScope,
    isCurrent: () => boolean): Promise<boolean> {
    try {
        const { router } = await import('expo-router');
        if (!isCurrent()) return false;
        router.push(buildNewSessionSeedRoute(input, scope));
        return true;
    } catch {
        return false;
    }
}

type OpenedSeed = Extract<SessionNewSessionSeedOutcome, { kind: 'opened' }>;
type OrdinaryNewSessionSeedOutcome = Exclude<SessionNewSessionSeedOutcome, OpenedSeed>
    | (OpenedSeed & Readonly<{ attachmentSaveFailure?: Readonly<{ errorCode: string }> }>);

/** Page-host navigation adapter shared by semantic Host API and authoring Actions. */
export async function openOrdinaryNewSessionSeed(params: Readonly<{
    seed: unknown;
    configurationDraft?: NewSessionDraft;
    teamModelSeed?: NewSessionTeamModelSeed;
    /** A host-owned identity for an existing draft or a fresh seed. */
    reuseDraftId?: string;
    presentation?: SessionAuthoringPresentation;
    afterSend?: 'open';
    /** Host-owned prepared media; never part of the public seed. */
    media?: ComposerDraftAppendContent | AdmittedComposerDraftItems;
    browserTabAttachment?: Parameters<typeof import('./newSessionSeedComposer').seedAndOpenNewSession>[0]['browserTabAttachment'];
    pluginId?: string;
    contributionLocalId?: string;
    scope: ServerAccountScope;
    signal?: AbortSignal;
    isCurrent: () => boolean;
    /** The control that asked; a docked New Session seats in the pane that holds it. */
    origin?: unknown;
    pageOwned?: PluginUiPageFieldV1;
}>): Promise<OrdinaryNewSessionSeedOutcome> {
    try {
        const [{ seedAndOpenNewSession }, { router }, { interceptNewSessionEntry }] = await Promise.all([
            import('./newSessionSeedComposer'),
            import('expo-router'),
            import('./navigation/newSessionEntry'),
        ]);
        const outcome = seedAndOpenNewSession({
            seed: params.seed,
            ...(params.reuseDraftId === undefined ? {} : { reuseDraftId: params.reuseDraftId }),
            ...(params.presentation?.createDraftId ? { createDraftId: params.presentation.createDraftId } : {}),
            ...(params.presentation?.botTemplate ? { botTemplate: params.presentation.botTemplate } : {}),
            ...(params.presentation?.workSuggestion ? { workSuggestion: params.presentation.workSuggestion } : {}),
            ...(params.presentation?.reviewHandover ? { reviewHandover: params.presentation.reviewHandover } : {}),
            ...(params.presentation?.recordAssociation ? { recordAssociation: params.presentation.recordAssociation } : {}),
            ...(params.configurationDraft ? { configurationDraft: params.configurationDraft } : {}),
            ...(params.teamModelSeed ? { teamModelSeed: params.teamModelSeed } : {}),
            ...(params.presentation?.instructionsDraft ? { instructionsDraft: params.presentation.instructionsDraft } : {}),
            ...(params.presentation?.prefillPromptAsContext ? { prefillPromptAsContext: true } : {}),
            ...(params.media ? { media: params.media } : {}),
            ...(params.browserTabAttachment ? { browserTabAttachment: params.browserTabAttachment } : {}),
            ...(params.pluginId ? { pluginId: params.pluginId } : {}),
            ...(params.contributionLocalId === undefined ? {} : { contributionLocalId: params.contributionLocalId }),
            scope: params.scope,
            ...(params.signal ? { signal: params.signal } : {}),
            isCurrent: () => params.isCurrent() && params.presentation?.isCurrent?.() !== false,
            admitOrigin: origin => admitProjectAuthoringOrigin(origin, params.scope),
            navigateToNewSession: ({ dataId, draftId, worktree, spawnServerId, machineId, directory }) => {
                if (params.presentation?.navigateToNewSession) {
                    params.presentation.navigateToNewSession({ dataId, draftId, worktree, spawnServerId, machineId, directory });
                    return;
                }
                const href = buildNewSessionSeedRoute({ dataId, draftId, worktree, spawnServerId, machineId, directory }, params.scope, params.afterSend);
                if (!interceptNewSessionEntry(href, params.origin, params.pageOwned)) router.push(href);
            },
        });
        if (outcome.kind === 'opened' && params.media) {
            try {
                const [{ flushAttachmentDraftsForKey }, { newSessionAttachmentDraftKey }, { resolveNewSessionDraftAttachmentFlowId }] = await Promise.all([
                    import('@/components/sessions/attachments/attachmentDraftMemoryStore'),
                    import('./attachments/newSessionAttachmentDraftStore'),
                    import('./attachments/newSessionDraftAttachmentFlowId'),
                ]);
                await flushAttachmentDraftsForKey(newSessionAttachmentDraftKey(resolveNewSessionDraftAttachmentFlowId(outcome.draftId), params.scope));
            } catch (error) {
                return { ...outcome, attachmentSaveFailure: {
                    errorCode: readActionErrorCodeV1(error) ?? 'operation_unavailable',
                } };
            }
        }
        return outcome;
    } catch {
        return { kind: 'unavailable', reason: 'navigation_unavailable' };
    }
}
