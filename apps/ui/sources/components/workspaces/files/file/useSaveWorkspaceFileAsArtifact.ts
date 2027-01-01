import * as React from 'react';
import { readArtifactBodyEditionFactsV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { OpenedWorkspaceFileEdition } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import type { ArtifactActionInputV1, ArtifactActionResultV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { createArtifactActionsClient, createMountedArtifactActionExecute, type ArtifactActionFailure } from '@/components/artifacts/artifactActionsClient';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { useWorkspaceFilePublicationTeam } from './useWorkspaceFilePublicationTeam';

type Receipt = ArtifactActionResultV1<'artifact.publish_from_file'>;
type Visibility = 'private' | 'team';
type Status = Readonly<{ kind: 'idle' | 'publishing' }>
    | Readonly<{ kind: 'sharing' | 'saved'; receipt: Receipt }>
    | Readonly<{ kind: 'failed'; failure: ArtifactActionFailure; receipt?: Receipt }>
    | Readonly<{ kind: 'approval'; approvalId: string; receipt?: Receipt }>;
type Dialog = Readonly<{ identity: string; isOpen: boolean; title: string; entrypoint: string; visibility: Visibility; selectedTeamId: string | null; status: Status }>;

const noDeck = () => null;
const watchNothing = () => () => {};

/** The PAGE surface renders this model; publication and audience changes use the existing Artifact Actions. */
export function useSaveWorkspaceFileAsArtifact(input: Readonly<{
    /** Captured from the source File's Account, rather than the currently focused Home. */
    scope: ServerAccountScope | null;
    sourceSessionId: string | null;
    sourceWorkspace?: ArtifactActionInputV1<'artifact.publish_from_file'>['workspace'] | null;
    filePath: string;
    expectedSha256?: string;
    openedEdition?: OpenedWorkspaceFileEdition;
    mime?: string;
    deckEdition?: Readonly<{
        read: () => OpenedWorkspaceFileEdition | null;
        watch: (listener: () => void) => () => void;
    }>;
    /** Present for an HTML folder: the page the bundle opens with; every file under the folder travels with it. */
    entrypoint?: string;
    sourceProject?: WorkspaceRefV1 | null;
    team?: Readonly<{ teamId: string; name: string }> | null;
}>) {
    const scope = React.useMemo(() => input.scope ? { serverId: input.scope.serverId, accountId: input.scope.accountId } : null,
        [input.scope?.serverId, input.scope?.accountId]);
    const identity = JSON.stringify([scope?.serverId, scope?.accountId, input.sourceSessionId,
        input.sourceWorkspace?.machineId, input.sourceWorkspace?.rootPath, input.filePath, input.expectedSha256, input.team?.teamId]);
    const fileName = input.filePath.split(/[\\/]/).filter(Boolean).at(-1) ?? input.filePath;
    const folder = input.entrypoint !== undefined;
    const initial = (): Dialog => ({ identity, isOpen: false, title: fileName, entrypoint: input.entrypoint ?? '',
        visibility: 'private', selectedTeamId: null, status: { kind: 'idle' } });
    const [dialog, setDialog] = React.useState<Dialog>(initial);
    const currentIdentity = React.useRef(identity);
    currentIdentity.current = identity;
    const submission = React.useRef<object | null>(null);
    if (dialog.identity !== identity) {
        submission.current = null;
        setDialog(initial());
    }
    React.useEffect(() => () => { submission.current = null; }, []);
    const sourceAudience = useWorkspaceFilePublicationTeam({ scope, sourceSessionId: input.sourceSessionId,
        sourceProject: input.sourceProject, enabled: dialog.isOpen && !input.team && !input.openedEdition });
    const team = input.team ?? sourceAudience.team;
    // The audience choice names one Team. A source-context change must never retarget that choice.
    if (dialog.visibility === 'team' && dialog.selectedTeamId !== team?.teamId
        && dialog.status.kind === 'idle') {
        setDialog(previous => ({ ...previous, visibility: 'private', selectedTeamId: null }));
    }
    const currentDeck = React.useSyncExternalStore(input.deckEdition?.watch ?? watchNothing, input.deckEdition?.read ?? noDeck, noDeck);
    const deck = input.expectedSha256 === undefined || currentDeck?.sha256 === input.expectedSha256 ? currentDeck : null;
    const mounted = useMountedActionExecution(dialog.isOpen && dialog.identity === identity ? scope : null);
    const opened = input.openedEdition;
    const client = React.useMemo(() => scope ? createArtifactActionsClient(scope,
        createMountedArtifactActionExecute((actionId, actionInput, operation) => {
            if (!opened || actionId !== 'artifact.publish_from_file') return mounted.execute(actionId, actionInput, operation);
            return mounted.executeForCaller(actionId, actionInput, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                artifactBinaryTransfer: { readOpenedWorkspaceFile: () => opened.bytes },
            }, operation);
        })) : null, [scope, opened, mounted.execute, mounted.executeForCaller]);
    const busy = dialog.status.kind === 'publishing' || dialog.status.kind === 'sharing';
    const receipt = 'receipt' in dialog.status ? dialog.status.receipt : undefined;
    const available = Boolean(scope && (input.sourceWorkspace || input.sourceSessionId));
    const sourceChanged = !receipt && dialog.status.kind === 'failed'
        && dialog.status.failure.code === 'artifact_source_digest_mismatch';
    const canSubmit = available && mounted.ready && dialog.isOpen && !sourceAudience.loading
        // The bytes on screen are all there is while the file's computer is off; nothing more can be read about them.
        && (receipt !== undefined || opened !== undefined || !deck || deck.pictureInspectionSettled === true)
        && (dialog.visibility === 'private' || dialog.selectedTeamId === team?.teamId)
        && (!folder || dialog.entrypoint.trim().length > 0)
        && !busy && !sourceChanged && dialog.status.kind !== 'approval' && dialog.status.kind !== 'saved';
    const submit = async (): Promise<string | null> => {
        const sessionId = input.sourceSessionId;
        const workspace = input.sourceWorkspace;
        if (!canSubmit || !client || (!workspace && !sessionId) || submission.current) return null;
        const run = {};
        submission.current = run;
        const isCurrent = () => submission.current === run && currentIdentity.current === identity;
        let published = receipt;
        const update = (status: Status) => { if (isCurrent()) setDialog(previous => ({ ...previous, status })); };
        try {
            if (!published) {
                update({ kind: 'publishing' });
                const expectedSha256 = input.expectedSha256 ?? deck?.sha256;
                const mime = input.mime ?? deck?.mimeType;
                const result = await client.publishWorkspaceFile({ path: input.filePath, title: dialog.title,
                    ...(expectedSha256 ? { expectedSha256, ...readArtifactBodyEditionFactsV1(deck) } : {}),
                    ...(mime ? { mime } : {}),
                    ...(folder ? { entrypoint: dialog.entrypoint.trim() } : {}),
                    ...(workspace ? { workspace } : {}) }, sessionId ? { sessionId } : undefined);
                if (!isCurrent()) return null;
                if ('approvalId' in result) { update({ kind: 'approval', approvalId: result.approvalId }); return null; }
                if (!result.ok) { update({ kind: 'failed', failure: result.failure }); return null; }
                published = result.value;
            }
            if (dialog.visibility === 'team') {
                if (!team) { update({ kind: 'failed', receipt: published, failure: { code: 'artifact_team_unavailable' } }); return null; }
                update({ kind: 'sharing', receipt: published });
                const result = await client.setAccessGrant({ artifactId: published.artifactId,
                    principal: { kind: 'team', teamId: team.teamId }, accessLevel: 'view' });
                if (!isCurrent()) return null;
                if ('approvalId' in result) { update({ kind: 'approval', approvalId: result.approvalId, receipt: published }); return null; }
                if (!result.ok) { update({ kind: 'failed', failure: result.failure, receipt: published }); return null; }
            }
            update({ kind: 'saved', receipt: published });
            return published.artifactId;
        } catch {
            update({ kind: 'failed', failure: { code: 'artifact_action_failed' }, ...(published ? { receipt: published } : {}) });
            return null;
        } finally {
            if (submission.current === run) submission.current = null;
        }
    };
    return {
        isOpen: dialog.isOpen, title: dialog.title, folder, entrypoint: dialog.entrypoint, visibility: dialog.visibility, status: dialog.status,
        approval: mounted.approval,
        team, audienceLoading: sourceAudience.loading, audienceUnavailable: sourceAudience.unavailable,
        receipt: receipt ?? null, savedArtifactId: dialog.status.kind === 'saved' ? dialog.status.receipt.artifactId : null,
        available, unavailableReason: available ? null : 'artifact_source_unavailable',
        busy, canSubmit, sourceChanged,
        previousPictureMayRemain: deck?.previousPictureMayRemain,
        canEditFields: !busy && !sourceChanged && !receipt && dialog.status.kind !== 'approval',
        open: () => { if (!busy) setDialog({ ...initial(), isOpen: true }); },
        dismiss: () => { if (!busy) setDialog(previous => ({ ...previous, isOpen: false })); },
        setTitle: (title: string) => { if (!busy && !receipt && dialog.status.kind !== 'approval') setDialog(previous => ({ ...previous, title })); },
        setEntrypoint: (entrypoint: string) => {
            if (folder && !busy && !receipt && dialog.status.kind !== 'approval') setDialog(previous => ({ ...previous, entrypoint }));
        },
        setVisibility: (visibility: Visibility) => {
            if (!busy && !receipt && dialog.status.kind !== 'approval' && (visibility === 'private' || team)) setDialog(previous => ({ ...previous,
                visibility, selectedTeamId: visibility === 'team' ? team?.teamId ?? null : null }));
        },
        submit,
    };
}
