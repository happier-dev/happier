import * as React from 'react';
import { Redirect, useLocalSearchParams, type Href } from '@/components/appShell/workspace/destinationRoute';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';

import { artifactViewRoute, resolveArtifactEditRedirect } from '@/components/artifacts/artifactBrowserModel';
import { artifactEditRoute } from '@/components/artifacts/artifactViewRoute';
import { ArtifactEditor } from '@/components/artifacts/ArtifactEditor';
import { useArtifactBody } from '@/components/artifacts/useArtifactBody';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { AddressedArtifactRoute } from '@/components/artifacts/AddressedArtifactRoute';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useArtifact } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { ArtifactNotFound } from '@/components/artifacts/ArtifactNotFound';
import { ArtifactBodyReadFailure } from '@/components/artifacts/ArtifactBodyReadFailure';

export function EditArtifactScreen(): React.ReactElement {
    const { id, serverId } = useLocalSearchParams<{ id: string; serverId?: string }>();
    if (serverId !== undefined) {
        return <AddressedArtifactRoute key={serverId} serverId={serverId}>
            {lifetime => <EditArtifactContent id={id} artifact={null} lifetime={lifetime} />}
        </AddressedArtifactRoute>;
    }
    return <ActiveArtifactEditor id={id} />;
}

function ActiveArtifactEditor({ id }: Readonly<{ id: string }>) {
    const artifact = useArtifact(id);
    return <EditArtifactContent id={id} artifact={artifact} />;
}

export { EditArtifactScreen as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={EditArtifactScreen} />; }

/** A kind with its own editor (a board, a workflow, a prompt…) edits there; a document edits here. */
export function EditArtifactContent(props: Readonly<{ id: string; artifact: DecryptedArtifact | null; lifetime?: ServerAccountScopeLifetime }>): React.ReactElement {
    // A held row is delegated before any reader mounts; an unopened one once its header arrives.
    const redirect = props.artifact ? resolveArtifactEditRedirect(props.artifact) : null;
    if (redirect) return <Redirect href={redirect as Href} />;
    return <EditDocument key={props.id} {...props} />;
}

function EditDocument(props: Readonly<{ id: string; artifact: DecryptedArtifact | null; lifetime?: ServerAccountScopeLifetime }>): React.ReactElement {
    const body = useArtifactBody(props.id, props.artifact, { readPolicy: 'addressed', lifetime: props.lifetime });
    const artifact = body.result?.artifact ?? props.artifact;
    const [opening, setOpening] = React.useState<Readonly<{
        artifact: DecryptedArtifact;
        lifetime: ServerAccountScopeLifetime;
    }> | null>(null);
    const lifetime = body.lifetime;
    const opened = opening !== null && opening.lifetime === lifetime && lifetime.isCurrent() ? opening.artifact : null;
    if (opening && !opened) setOpening(null);

    // Keep an opened Document's local editor through later reads. Save compares against the
    // opening revision, and the same Account can still copy its draft if the Home no longer opens the Doc.
    const failure = body.state === 'failed' ? <ArtifactBodyReadFailure failure={body.failure} onRetry={body.retry}
        testID="artifact-editor:failed" teamSignIn={{
            serverId: lifetime?.scope.serverId ?? null,
            returnTo: artifactEditRoute(props.id, props.lifetime?.scope.serverId),
        }} /> : null;
    const unavailable = body.state === 'missing' || (body.state === 'ready' && !artifact?.isDecrypted)
        ? <ArtifactNotFound testID="artifact-editor:unavailable" ownPage={opened === null} /> : null;
    if (opened) {
        return <ArtifactEditor artifact={opened} mode="edit" addressedScope={props.lifetime?.scope} readNotice={failure ?? unavailable} />;
    }
    if (failure) return failure;
    if (body.state === 'loading') return <SurfaceStateCard testID="artifact-editor:loading" kind="loading" title={t('common.loading')} />;
    if (!artifact?.isDecrypted || !lifetime?.isCurrent() || unavailable) {
        return unavailable ?? <ArtifactNotFound testID="artifact-editor:unavailable" ownPage />;
    }

    const redirect = resolveArtifactEditRedirect(artifact);
    if (redirect) {
        const serverId = props.lifetime?.scope.serverId;
        return <Redirect href={(serverId ? artifactViewRoute(artifact.id, { serverId }) : redirect) as Href} />;
    }
    if (artifact.body === null || typeof artifact.body === 'string') setOpening({ artifact, lifetime });
    return <ArtifactEditor artifact={artifact} mode="edit" addressedScope={props.lifetime?.scope} />;
}
