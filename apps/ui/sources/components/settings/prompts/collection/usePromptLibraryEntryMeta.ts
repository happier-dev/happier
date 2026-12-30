import * as React from 'react';

import type { PromptLibraryStoredArtifact } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import type { PageHeaderMetaFact } from '@/components/ui/layout/PageHeader';
import { describeArtifactTeam } from '@/components/artifacts/owner/groupArtifactsByOwner';
import { useArtifact } from '@/sync/domains/state/storage';
import { t } from '@/text';

/**
 * Who shared a saved prompt and its origin, for its editor header. A new draft has none.
 */
export function usePromptLibraryEntryMeta(artifactId: string | null, qualified?: Readonly<{
    artifact: PromptLibraryStoredArtifact | null | undefined;
}>): readonly PageHeaderMetaFact[] {
    const artifact = useArtifact(qualified ? '' : artifactId ?? '');
    const header = qualified ? qualified.artifact?.header : artifact?.header;
    const origin = artifactId && typeof header?.origin === 'string' ? header.origin : null;
    const stored = qualified?.artifact;
    const sharedBy = artifactId && stored?.owned === false ? describeArtifactTeam(stored)
        ?? (stored.ownerDisplayName ? t('workflows.triggers.guided.profile.sharedBy', { name: stored.ownerDisplayName }) : undefined) : undefined;
    return React.useMemo(() => {
        const facts: PageHeaderMetaFact[] = [];
        if (sharedBy) facts.push({ key: 'owner', text: sharedBy });
        if (origin === 'imported') facts.push({ key: 'origin', text: t('promptLibrary.imported') });
        if (origin === 'built_in') facts.push({ key: 'origin', text: t('promptLibrary.builtIn') });
        return facts;
    }, [origin, sharedBy]);
}
