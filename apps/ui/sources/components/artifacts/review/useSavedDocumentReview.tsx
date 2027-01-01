import * as React from 'react';

import { ResultAccepted } from '@/components/results/ResultChecks';
import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope, useActiveServerAccountScopeLifetime, useArtifact } from '@/sync/domains/state/storage';

import { useArtifactVersion } from '../useArtifactVersion';
import { useDocumentReviewSteps } from './DocumentReviewSteps';
import { useDocumentReview } from './useDocumentReview';

/** Who accepted exactly this version, by the read its own page uses; without an answer it says nothing. */
function SavedVersionAccepted({ artifactId, bodyVersion }: Readonly<{ artifactId: string; bodyVersion: number }>) {
    const { result } = useArtifactVersion(artifactId, bodyVersion);
    return <ResultAccepted acceptance={result?.acceptance} bodyVersion={bodyVersion} actionsFollow={false} />;
}

/**
 * For a Document that is written on a page of its own (a prompt): under its editor, who read its saved version and who
 * accepted it, once somebody did; in the page's menu, the way to have it reviewed. The parts are those of its reading
 * page, where what was found stands at its sentences.
 */
export function useSavedDocumentReview(input: Readonly<{
    artifactId: string | undefined;
    /** The saved version the editor holds. */
    bodyVersion: number | undefined;
    scope: ServerAccountScope | null;
    /** Nothing unsaved stands above: a reader would get other words than the person sees. */
    canChange: boolean;
}>): Readonly<{ line: React.ReactElement | null; menuAction: PageHeaderMenuAction | null }> {
    const { artifactId = '', bodyVersion, scope } = input;
    const activeScope = useActiveServerAccountScope();
    const lifetime = useActiveServerAccountScopeLifetime();
    // Only the Home the App is on keeps this Document at hand; from another one the version's own page says it.
    const here = scope !== null && areServerAccountScopesEqual(scope, activeScope);
    const row = useArtifact(here ? artifactId : '');
    const artifact = React.useMemo(() => row?.isDecrypted && bodyVersion !== undefined ? { ...row, bodyVersion } : null, [bodyVersion, row]);
    const review = useDocumentReview({ artifactId, shownVersion: bodyVersion, scope, enabled: artifact !== null });
    const { end, have } = useDocumentReviewSteps({ review, artifact, scope, lifetime: here ? lifetime : null,
        canChange: input.canChange, canStart: here, column: null, earlier: false, startInMenu: true });
    if (!artifact || bodyVersion === undefined) return { line: null, menuAction: null };
    return {
        line: <ItemGroup surface="none"><BareSectionContent>
            <SavedVersionAccepted artifactId={artifactId} bodyVersion={bodyVersion} />
            {end}
        </BareSectionContent></ItemGroup>,
        menuAction: have && { id: 'review', testID: have.testID, title: have.label, loading: have.busy, opensChooser: true, onSelect: have.onPress },
    };
}
