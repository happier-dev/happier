import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { DetailsTabHeader } from '@/components/appShell/panes/details/header/DetailsTabHeader';
import { useNavigationTitleChromePublisher } from '@/components/ui/layout/navigationTitleChrome';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScope, useArtifact } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { AddressedArtifactRoute } from './AddressedArtifactRoute';
import { ArtifactVersionChoice } from './ArtifactVersionChoice';
import { ArtifactView } from './ArtifactView';
import { artifactTextNamesItself } from './artifactBrowserModel';
import type { ArtifactDetailsResource } from './artifactDetailsTab';
import { artifactViewRoute } from './artifactViewRoute';

type ArtifactDetailsTabProps = Readonly<{
    resource: ArtifactDetailsResource;
    /** What the tab was opened as, until the Artifact itself is read. */
    title: string;
    serverId: string | null;
    sessionId: string;
    onChooseVersion: (bodyVersion: number, title: string) => void;
    /** The strip's tab takes the entry's own name, and keeps it when the App opens again. */
    onNamed: (title: string) => void;
    onClose: () => void;
}>;

/** A result opened beside its conversation: the version in the head, the work under it (lab agents-at-work, story 2 "Look at one"). */
export function ArtifactDetailsTabView(props: ArtifactDetailsTabProps) {
    const active = useActiveServerAccountScope();
    const { serverId } = props;
    if (serverId === null || (active !== null && areServerProfileIdentifiersEquivalent(serverId, active.serverId))) return <StoredArtifact {...props} />;
    return <AddressedArtifactRoute serverId={serverId}>
        {lifetime => <OpenedArtifact {...props} artifact={null} lifetime={lifetime} />}
    </AddressedArtifactRoute>;
}

function StoredArtifact(props: ArtifactDetailsTabProps) {
    return <OpenedArtifact {...props} artifact={useArtifact(props.resource.artifactId)} />;
}

function OpenedArtifact(props: ArtifactDetailsTabProps & Readonly<{ artifact: DecryptedArtifact | null; lifetime?: ServerAccountScopeLifetime }>) {
    const { resource, serverId } = props;
    // The store may hold neither its name nor its newest version until the entry itself is read.
    const [opened, setOpened] = React.useState<DecryptedArtifact | null>(null);
    const [notFound, setNotFound] = React.useState(false);
    const artifact = props.artifact ?? opened;
    const router = useRouter();
    const title = artifact?.title?.trim() || props.title;
    // A tab brought back by its address knows only the entry's id: the strip takes the name the head shows.
    const inStrip = useNavigationTitleChromePublisher()?.setDetailTitle !== undefined;
    const { onNamed } = props;
    const unnamed = inStrip && artifact !== null && title !== props.title;
    React.useEffect(() => { if (unnamed) onNamed(title); }, [unnamed, onNamed, title]);
    const choose = (bodyVersion: number) => props.onChooseVersion(bodyVersion, title);
    return <View style={styles.root}>
        <DetailsTabHeader testID="artifact:tab" title={title} bodyNamesItself={artifact !== null && artifactTextNamesItself(artifact) === true}
            actions={notFound || resource.bodyVersion === undefined ? undefined : <ArtifactVersionChoice artifactId={resource.artifactId} bodyVersion={resource.bodyVersion}
                latestVersion={opened?.bodyVersion ?? artifact?.bodyVersion} home={props.lifetime?.scope} onChoose={choose} />}
            menuActions={notFound ? undefined : [{ id: 'page', title: t('artifacts.browser.openAsPage'), testID: 'artifact:tab.openAsPage',
                onSelect: () => router.push(artifactViewRoute(resource.artifactId, { serverId: serverId ?? undefined, bodyVersion: resource.bodyVersion, filePosition: resource.filePosition }) as never) }]} />
        <ArtifactView artifactId={resource.artifactId} artifact={props.artifact} presentation="pane" besideSessionId={props.sessionId} bodyVersion={resource.bodyVersion} filePosition={resource.filePosition}
            lifetime={props.lifetime} onChooseVersion={choose} onOpened={setOpened} onNotFound={setNotFound} onDeleted={props.onClose} />
    </View>;
}

const styles = StyleSheet.create(() => ({ root: { flex: 1, minHeight: 0, minWidth: 0 } }));
