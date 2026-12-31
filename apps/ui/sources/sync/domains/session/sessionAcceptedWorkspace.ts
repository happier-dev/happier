import type { SessionAcceptedWorkspaceV2, WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { projectSessionAcceptedWorkspaceV2, resolveSessionProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { resolveSessionProjectContextSourceV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { Session } from '@/sync/domains/state/storageTypes';
import { admitProjectWorkspaceCensusForSubject } from '@/sync/domains/workspaces/projectWorkspaceCensusAdmission';
import { readCurrentProjectAccountRows, readProjectAccountCensusLookup, readProjectAccountWorkspaceRefs, type ProjectAccountCensusLookup, type ProjectAccountRowsSnapshot } from '@/sync/domains/workspaces/projectAccountRows';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import { readSessionListRenderableOwnerMetadataView } from './listing/sessionListRenderableSessionProjection';
import type { SessionListRenderableSession } from './listing/sessionListRenderable';
import { readSessionOwnerMetadataView, resolveSessionOwnerMetadataViewRead } from './readSessionOwnerMetadataView';

/** Reuses the opened Account's admitted, indexed census; never inventories or guesses from paths. */
export function readSessionAcceptedWorkspaceRef(session: Pick<Session, 'ownerAccountId' | 'access' | 'accessLevel'
    | 'metadataLayoutVersion' | 'metadata' | 'ownerMetadataView'>, scope: ServerAccountScope | null,
    state: Parameters<typeof readCurrentProjectAccountRows>[0]): WorkspaceRefV1 | null {
    return resolveAcceptedWorkspaceRef(session, scope, state, readSessionOwnerMetadataView(session));
}

/** Why a Session has no accepted checkout: there is none, or that isn't known yet. Somebody else's Session has none here. */
export function readSessionCheckoutLookup(session: Parameters<typeof readSessionAcceptedWorkspaceRef>[0] | null, scope: ServerAccountScope,
    state: Parameters<typeof readCurrentProjectAccountRows>[0]): ProjectAccountCensusLookup {
    if (!session) return 'reading';
    const { admitted } = admitProjectWorkspaceCensusForSubject({
        subject: { kind: 'session', ownerAccountId: session.ownerAccountId, access: session.access, accessLevel: session.accessLevel },
        rowServerId: scope.serverId, censusServerId: scope.serverId, viewerAccountId: scope.accountId, workspaceRefs: undefined,
    });
    if (!admitted) return 'read';
    return resolveSessionOwnerMetadataViewRead(session).kind === 'not_projected' ? 'reading' : readProjectAccountCensusLookup(state);
}

/** The picker borrows the same Account checkout resolution using the admitted list projection. */
export function readSessionListAcceptedWorkspaceRef(session: SessionListRenderableSession, scope: ServerAccountScope,
    state: Parameters<typeof readCurrentProjectAccountRows>[0]): WorkspaceRefV1 | null {
    const metadata = session.metadataUnavailable ? null : readSessionListRenderableOwnerMetadataView(session);
    return resolveAcceptedWorkspaceRef(session, scope, state, metadata);
}

function resolveAcceptedWorkspaceRef(session: Pick<Session, 'ownerAccountId' | 'access' | 'accessLevel'>,
    scope: ServerAccountScope | null, state: Parameters<typeof readCurrentProjectAccountRows>[0],
    metadata: ReturnType<typeof readSessionOwnerMetadataView>): WorkspaceRefV1 | null {
    const { resolved } = resolveAcceptedWorkspaceContext(session, scope, readCurrentProjectAccountRows(state), metadata);
    return resolved?.kind === 'resolved' ? resolved.ref ?? null : null;
}

function resolveAcceptedWorkspaceContext(session: Pick<Session, 'ownerAccountId' | 'access' | 'accessLevel'>,
    scope: ServerAccountScope | null, currentRows: ProjectAccountRowsSnapshot | null,
    metadata: ReturnType<typeof readSessionOwnerMetadataView>) {
    if (!scope) return { resolved: undefined, workspaceRefs: undefined };
    const rows = areServerAccountScopesEqual(scope, currentRows?.scope) ? currentRows : null;
    const census = admitProjectWorkspaceCensusForSubject({
        subject: { kind: 'session', ownerAccountId: session.ownerAccountId, access: session.access, accessLevel: session.accessLevel },
        rowServerId: scope.serverId, censusServerId: rows?.scope.serverId, viewerAccountId: scope.accountId,
        workspaceRefs: rows ? readProjectAccountWorkspaceRefs({ projectAccountRows: rows }) : undefined, sessionProjectKeyResolver: rows?.sessionProjectKeyResolver,
    });
    const resolved = metadata && census.workspaceRefs ? census.sessionProjectKeyResolver
        ? census.sessionProjectKeyResolver(metadata, scope.serverId)
        : resolveSessionProjectKeyV1(metadata, scope.serverId, census.workspaceRefs, workspaceRefResolutionContextV1()) : null;
    return { resolved, workspaceRefs: census.workspaceRefs };
}

/** Explicit scoped reads consume the captured Account's opened census, independently of global focus. */
export function readSessionAcceptedWorkspaceContext(session: Parameters<typeof readSessionAcceptedWorkspaceRef>[0],
    scope: ServerAccountScope, rows: ProjectAccountRowsSnapshot) {
    const { resolved, workspaceRefs } = resolveAcceptedWorkspaceContext(session, scope, rows, readSessionOwnerMetadataView(session));
    const ref = resolved?.kind === 'resolved' ? resolved.ref : undefined;
    return { projectContextSource: resolveSessionProjectContextSourceV1({
        resolution: resolved ?? { kind: 'unavailable' }, workspaceRefs: workspaceRefs ?? [],
    }), ...(resolved?.kind === 'resolved' ? { projectKey: resolved.projectKey } : {}),
        ...(ref ? { acceptedWorkspace: projectSessionAcceptedWorkspaceV2(ref) } : {}) };
}

export function readSessionAcceptedWorkspace(...input: Parameters<typeof readSessionAcceptedWorkspaceRef>): SessionAcceptedWorkspaceV2 | undefined {
    const ref = readSessionAcceptedWorkspaceRef(...input);
    return ref ? projectSessionAcceptedWorkspaceV2(ref) : undefined;
}
