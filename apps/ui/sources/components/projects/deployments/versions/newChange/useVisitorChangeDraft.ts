import * as React from 'react';
import { DESIGN_ACTION_IDS, designActionName } from '@happier-dev/plugins-design/action-ids';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { admitProjectAuthoringOrigin, buildProjectNewSessionOrigin, buildProjectNewSessionSeed } from '@/components/projects/detail/projectRouteState';
import { readNewSessionDraftFromRepository, writeNewSessionInstructionsToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { applyNewSessionDraftSeedV1 } from '@/components/sessions/new/newSessionDraftSeed';
import { seedAndOpenNewSession } from '@/components/sessions/new/newSessionSeedComposer';
import { buildNewSessionSeedRoute } from '@/components/sessions/new/newSessionSeedNavigation';
import type { NewSessionHostParams } from '@/components/sessions/new/navigation/newSessionHost';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { selectMostRecentSourceCheckout } from '@/sync/domains/workspaces/workspaceRefs';
import { workspaceScopeFromProject } from '@/sync/domains/workspaces/workspaceScope';
import { useWorkspaceRefsSelector } from '@/sync/store/hooks';

/** An Agent that draws some of the versions, beside the one the Session starts. */
export type VersionDrawer = Readonly<{ agentId: string; name: string }>;

export type VisitorChangeDraftInput = Readonly<{
    projectSourceId: string;
    environmentId: string;
    purpose: 'versions' | 'flag' | 'value';
    page: Readonly<{ address: string; path: string; title: string | null }> | null;
    versions: number | null;
    drawWith?: VersionDrawer | null;
    wish?: string;
}>;

type VisitorChangeDraft = Readonly<{ status: 'opening' } | { status: 'ready'; params: NewSessionHostParams }
    | { status: 'unavailable'; code: string }>;

const OPENING: VisitorChangeDraft = { status: 'opening' };
const RETIRED: VisitorChangeDraft = { status: 'unavailable', code: 'host_retired' };

function visitorInstructions(serverId: string, input: VisitorChangeDraftInput) {
    const environment = { serverId, projectSourceId: input.projectSourceId, environmentId: input.environmentId };
    const markdown = [
        `Environment: ${JSON.stringify(environment)}.`,
        `Purpose: ${input.purpose}.`,
        ...(input.page ? [`Page address: ${JSON.stringify(input.page.address)}.`] : []),
        ...(input.purpose === 'versions'
            ? [
                `Use Design's Redesign a live page workflow. Read ${designActionName(DESIGN_ACTION_IDS.guide)} for Design's instructions.`,
                `Use ${designActionName(DESIGN_ACTION_IDS.extract)} for the live page and ${designActionName(DESIGN_ACTION_IDS.panelStart)} to draw ${input.versions} designs.`,
                ...(input.drawWith ? [`This Session’s own Agent and ${input.drawWith.name} (Agent id ${JSON.stringify(input.drawWith.agentId)}) share the drawing. Pass \`engines\` with ${input.versions} entries from execution.backends.enabled, taking turns between the two.`] : []),
                `Pass \`visitorTest\` to panel/start as \`${JSON.stringify({ key: 'choose-a-new-short-key', environment })}\`, replacing the example key with a short new key of your choosing.`,
                'The versions count is the number of alternative designs. The original is separate.',
                'Present the designs and wait for the person to choose Build these before implementing anything.',
            ]
            : [
                input.purpose === 'flag'
                    ? 'Implement the requested change behind variant(key, original).'
                    : 'Make the named text or finite number read its value through variant(key, original), using a default of the same type.',
                'Keep the original behavior as the fallback. Save the version record for this Environment through deployment.version.save.',
                'Open an ordinary pull request for the implementation. Leave every version inactive. Do not publish, deploy, or start a test.',
                'As each reference becomes available, reopen the private draft for this Environment and key. Merge the Session ID, pull request URL and provider ID, each version’s exact Design ref and revision (and saved build number when available), or the release receipt ID into its links. Keep the existing words, choices, and other links. Save it with deployment.version.save and the opened expectedRevision, omitting serving and using the Home’s private draft Artifact path. If it reports a conflict, reopen, merge, and save again.',
            ]),
    ].join('\n');
    return { title: input.page?.address ?? input.environmentId, markdown };
}

type ReadyDraft = Extract<VisitorChangeDraft, { status: 'ready' }>;
type DraftEntry = Readonly<{ draftId: string; result: ReadyDraft; versions: number | null; drawWith: string | null }>;

export type VisitorChangeDrafts = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    entries: Map<string, DraftEntry>;
}>;

export function useVisitorChangeDrafts(lifetime: ServerAccountScopeLifetime | null): VisitorChangeDrafts | null {
    const accountLifetime = lifetime && readServerAccountScopeOwnerLifetime(lifetime);
    const [drafts, setDrafts] = React.useState<VisitorChangeDrafts | null>(null);
    if ((drafts?.lifetime ?? null) === accountLifetime) return drafts;
    const next = accountLifetime ? { lifetime: accountLifetime, entries: new Map<string, DraftEntry>() } : null;
    setDrafts(next);
    return next;
}

export function useVisitorChangeDraft(
    lifetime: ServerAccountScopeLifetime | null,
    input: VisitorChangeDraftInput | null,
    drafts?: VisitorChangeDrafts | null,
): VisitorChangeDraft {
    const localDrafts = useVisitorChangeDrafts(drafts === undefined ? lifetime : null);
    const suppliedHolder = drafts === undefined ? localDrafts : drafts;
    const holder = suppliedHolder && lifetime && suppliedHolder.lifetime === readServerAccountScopeOwnerLifetime(lifetime)
        ? suppliedHolder : null;
    const projectSourceId = input?.projectSourceId;
    const serverId = lifetime?.scope.serverId;
    const checkout = useWorkspaceRefsSelector(refs =>
        projectSourceId && serverId ? selectMostRecentSourceCheckout(refs, projectSourceId, serverId) : null);
    const key = input ? JSON.stringify([input.projectSourceId, input.environmentId, input.purpose, input.page?.address]) : null;
    const [opened, setOpened] = React.useState<Readonly<{ holder: VisitorChangeDrafts; key: string; result: ReadyDraft }> | null>(null);
    const [refusal, setRefusal] = React.useState<Readonly<{ key: string; lifetime: ServerAccountScopeLifetime; code: string }> | null>(null);

    React.useEffect(() => {
        if (!key || !input || !lifetime?.isCurrent() || !holder) {
            setOpened(null);
            setRefusal(null);
            return;
        }
        const { scope } = lifetime;
        const versions = input.purpose === 'versions' ? input.versions : null;
        if (input.purpose === 'versions' && (versions === null || !Number.isInteger(versions) || versions < 1 || versions > 4)) return;
        const drawWith = versions === null ? null : input.drawWith?.agentId ?? null;
        const entry = holder.entries.get(key);
        if (entry) {
            if (versions !== entry.versions || drawWith !== entry.drawWith) {
                if (readNewSessionDraftFromRepository({ scope, draftId: entry.draftId })) {
                    writeNewSessionInstructionsToRepository({
                        scope,
                        draftId: entry.draftId,
                        instructionsDraft: visitorInstructions(scope.serverId, input),
                        materializationIntent: 'seededContext',
                    });
                }
                holder.entries.set(key, { ...entry, versions, drawWith });
            }
            setOpened(previous => previous?.result === entry.result ? previous : { holder, key, result: entry.result });
            return;
        }
        if (!checkout) return;
        const origin = buildProjectNewSessionOrigin({
            scope, workspace: workspaceAddressFromRefV2(checkout), page: 'deployments', routeParams: {},
        });
        if (!origin) {
            setRefusal(previous => previous?.key === key && previous.lifetime === lifetime ? previous
                : { key, lifetime, code: 'origin_unavailable' });
            return;
        }
        const { page, wish } = input;
        let hostParams: NewSessionHostParams | undefined;
        const configurationDraft = applyNewSessionDraftSeedV1({ seed: {}, existingDraft: null, updatedAt: Date.now() });
        const outcome = seedAndOpenNewSession({
            scope,
            prefillPromptAsContext: true,
            isCurrent: lifetime.isCurrent,
            admitOrigin: captured => admitProjectAuthoringOrigin(captured, scope),
            seed: {
                ...buildProjectNewSessionSeed(workspaceScopeFromProject(checkout, checkout.rootPath), origin),
                ...(wish?.trim() ? { prompt: wish } : {}),
                ...(page ? { currentUiContext: {
                    navigation: { area: 'projects', screen: 'deployments', title: page.title?.trim() || page.address },
                    detail: { address: page.address, path: page.path },
                    commands: [],
                } } : {}),
            },
            configurationDraft: { ...configurationDraft, instructionsDraft: visitorInstructions(scope.serverId, input) },
            navigateToNewSession: route => { hostParams = buildNewSessionSeedRoute(route, scope, 'open').params; },
        });
        if (outcome.kind !== 'opened' || !hostParams) {
            const code = outcome.kind === 'opened' ? 'navigation_unavailable' : outcome.reason;
            setRefusal(previous => previous?.key === key && previous.lifetime === lifetime && previous.code === code ? previous
                : { key, lifetime, code });
            return;
        }
        const result: ReadyDraft = { status: 'ready', params: hostParams };
        holder.entries.set(key, { draftId: outcome.draftId, versions, drawWith, result });
        setOpened({ holder, key, result });
    }, [checkout, holder, input, key, lifetime]);

    if (!input) return OPENING;
    if (!lifetime?.isCurrent() || !holder) return RETIRED;
    if (opened?.key === key && opened.holder === holder) return opened.result;
    if (!checkout) return { status: 'unavailable', code: 'workspace_unavailable' };
    if (refusal?.key === key && refusal.lifetime === lifetime) return { status: 'unavailable', code: refusal.code };
    return OPENING;
}
