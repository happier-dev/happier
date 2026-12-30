import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ComposerBannerCollapseProvider } from '@/components/sessions/composerBanners/ComposerBannerCollapseProvider';
import { NewSessionScreenEntry } from '@/components/sessions/new/NewSessionScreenEntry';
import { NewSessionEmbeddedHostProvider, type NewSessionHostParams } from '@/components/sessions/new/navigation/newSessionHost';
import { useNewSessionEmbeddedHostState } from '@/components/sessions/new/navigation/useNewSessionEmbeddedHostState';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { useVisitorChangeDraft, type VisitorChangeDraftInput, type VisitorChangeDrafts } from './useVisitorChangeDraft';

/** The ordinary New Session composer, with the page and what it is for already in the draft. */
export const VisitorChangeComposer = React.memo(function VisitorChangeComposer({ lifetime, input, drafts }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    input: VisitorChangeDraftInput;
    /** The drafts of the page around it, so coming back to a page finds what was written there. */
    drafts: VisitorChangeDrafts | null;
}>) {
    const draft = useVisitorChangeDraft(lifetime, input, drafts);
    if (draft.status === 'opening') return <View style={styles.waits} />;
    if (draft.status === 'unavailable') return <SurfaceStateCard kind="unavailable" title={t('pageChanges.composerFailed')} diagnosticCode={draft.code} />;
    return <Composer key={String(draft.params.draftId)} params={draft.params} placeholder={t(input.purpose === 'versions' ? 'pageChanges.sayPlaceholder' : 'pageChanges.buildPlaceholder')} />;
});

function Composer({ params, placeholder }: Readonly<{ params: NewSessionHostParams; placeholder: string }>) {
    const { host, markDemanded } = useNewSessionEmbeddedHostState(params);
    return (
        <View testID="new-change.composer" onFocus={markDemanded} onPointerEnter={markDemanded} onTouchStart={markDemanded}>
            <NewSessionEmbeddedHostProvider host={host}>
                <ComposerBannerCollapseProvider key={String(host.params.draftId)}>
                    <React.Suspense fallback={<View style={styles.waits} />}>
                        <NewSessionScreenEntry presentation="embedded" inputPlaceholder={placeholder} />
                    </React.Suspense>
                </ComposerBannerCollapseProvider>
            </NewSessionEmbeddedHostProvider>
        </View>
    );
}

// The composer's own height at rest, so what stands below it does not jump.
const styles = StyleSheet.create(() => ({ waits: { height: 126 } }));
