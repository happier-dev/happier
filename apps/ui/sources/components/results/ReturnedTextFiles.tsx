import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { useActiveServerAccountScope, useStorage } from '@/sync/domains/state/storage';
import { readReturnedFiles } from './returnedLines';
import { ReturnedResults, type ReturnedResultsItem } from './ReturnedResults';
import { readReturnedArtifactReference } from './returnedResult';

const INVENTORY_OPTIONS = { includeProvenance: true } as const;

/** The files a stored answer names, at the versions it names. One this reader doesn't hold has its name and no way in. */
export function ReturnedTextFiles({ words, serverId, testID }: Readonly<{ words: string; serverId: string | null | undefined; testID: string }>) {
    const router = useRouter();
    const files = React.useMemo(() => readReturnedFiles(words), [words]);
    const activeScope = useActiveServerAccountScope(serverId ?? undefined);
    // The Run page's own list. Opened straight on a phone's review, the page behind the sheet hasn't asked for it.
    useArtifactInventoryRead(false, 'browserListed', INVENTORY_OPTIONS);
    const scope = React.useMemo(() => ({ artifacts: files.map(({ artifactId }) => artifactId) }), [files]);
    const held = useStorage(useShallow(state => files.map(({ artifactId }) => activeScope ? state.artifacts[artifactId] : undefined)), scope);
    const items = React.useMemo(() => files.map((file, index): ReturnedResultsItem => {
        const { artifactId, bodyVersion, title } = file;
        const artifact = held[index];
        const item = { key: `${artifactId}:${bodyVersion}`, testID: `${testID}:${artifactId}` };
        if (!artifact?.isDecrypted) return { ...item, reference: { kind: 'artifact', artifactId, bodyVersion, title } };
        return { ...item, reference: readReturnedArtifactReference(artifact, bodyVersion), onOpen: () => {
            router.push(artifactViewRoute(artifactId, { serverId: artifact.sourceServerId ?? serverId ?? undefined, bodyVersion }) as never);
            return true;
        } };
    }), [files, held, router, serverId, testID]);
    return <ReturnedResults testID={testID} items={items} serverId={serverId} />;
}
