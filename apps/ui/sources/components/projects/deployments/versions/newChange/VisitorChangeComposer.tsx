import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { projectSourceRoute } from '@/components/projects/sources/projectSourceNavigation';
import { ComposerBannerCollapseProvider } from '@/components/sessions/composerBanners/ComposerBannerCollapseProvider';
import { useNewSessionDraftDockPresentation } from '@/components/sessions/new/hooks/useNewSessionDraftPresentation';
import { NewSessionScreenEntry } from '@/components/sessions/new/NewSessionScreenEntry';
import { NewSessionEmbeddedHostProvider, type NewSessionEmbeddedHost, type NewSessionHostParams } from '@/components/sessions/new/navigation/newSessionHost';
import { useNewSessionEmbeddedHostState } from '@/components/sessions/new/navigation/useNewSessionEmbeddedHostState';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { ExampleLine, NoteLine } from './ExampleLine';
import { createVersionsChip, type ComposerAgent, type VersionsChoice } from './VersionsChip';
import { useVisitorChangeDraft, type VisitorChangeDraftInput, type VisitorChangeDrafts } from './useVisitorChangeDraft';

/** The ordinary New Session composer, with the page and what it is for already in the draft. */
export const VisitorChangeComposer = React.memo(function VisitorChangeComposer({ lifetime, input, drafts, versionsChoice, example, note }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    input: VisitorChangeDraftInput;
    /** The drafts of the page around it, so coming back to a page finds what was written there. */
    drafts: VisitorChangeDrafts | null;
    versionsChoice: VersionsChoice | null;
    /** What somebody could write here; a press writes it. */
    example: string | null;
    note: string | null;
}>) {
    const router = useRouter();
    const draft = useVisitorChangeDraft(lifetime, input, drafts);
    if (draft.status === 'opening') return <View style={styles.waits} />;
    if (draft.status === 'unavailable' && draft.code === 'workspace_unavailable') return <SurfaceStateCard testID="new-change.no-folder" kind="unavailable" iconName="folder" title={t('pageChanges.noFolder')} reason={t('pageChanges.noFolderBody')}
        action={{ label: t('pageChanges.toProject'), onPress: () => router.push(projectSourceRoute(input.projectSourceId, lifetime.scope.serverId)) }} />;
    if (draft.status === 'unavailable') return <SurfaceStateCard kind="unavailable" title={t('pageChanges.composerFailed')} diagnosticCode={draft.code} />;
    return <Composer key={String(draft.params.draftId)} lifetime={lifetime} params={draft.params} versionsChoice={versionsChoice} example={example} note={note}
        placeholder={t(input.purpose === 'versions' ? 'pageChanges.sayPlaceholder' : 'pageChanges.buildPlaceholder')} />;
});

function Composer({ lifetime, params, placeholder, versionsChoice, example, note }: Readonly<{ lifetime: ServerAccountScopeLifetime; params: NewSessionHostParams; placeholder: string; versionsChoice: VersionsChoice | null; example: string | null; note: string | null }>) {
    const { host, markDemanded } = useNewSessionEmbeddedHostState(params);
    const { serverId } = lifetime.scope;
    const phone = useDeviceType() === 'phone';
    const [agent, setAgent] = React.useState<ComposerAgent | null>(null);
    const onComposerAgentChange = React.useCallback<NonNullable<NewSessionEmbeddedHost['onComposerAgentChange']>>((agentId, label, machineId, targetKey) => {
        setAgent(agentId && label ? { agentId, label, machineId, targetKey: targetKey ?? null } : null);
    }, []);
    const extraActionChips = React.useMemo(() => versionsChoice ? [createVersionsChip({ ...versionsChoice, serverId, agent })] : undefined, [agent, serverId, versionsChoice]);
    const own = React.useMemo(() => ({ ...host, onComposerAgentChange, extraActionChips, explainsDraft: true }), [extraActionChips, host, onComposerAgentChange]);
    const { hasText } = useNewSessionDraftDockPresentation(lifetime.scope, typeof host.params.draftId === 'string' ? host.params.draftId : null);
    const { setParams } = host;
    return (
        <View testID="new-change.composer" style={[styles.composer, phone ? styles.composerPhone : null]} onFocus={markDemanded} onPointerEnter={markDemanded} onTouchStart={markDemanded}>
            <NewSessionEmbeddedHostProvider host={own}>
                <ComposerBannerCollapseProvider key={String(host.params.draftId)}>
                    <React.Suspense fallback={<View style={styles.waits} />}>
                        <NewSessionScreenEntry presentation="embedded" inputPlaceholder={placeholder} />
                    </React.Suspense>
                </ComposerBannerCollapseProvider>
            </NewSessionEmbeddedHostProvider>
            {example ? <ExampleLine example={example} hidden={hasText} onPress={() => setParams({ suggestedPrompt: example })} /> : null}
            {note ? <NoteLine>{note}</NoteLine> : null}
        </View>
    );
}

// The composer's own height at rest, so what stands below it does not jump.
const styles = StyleSheet.create(() => ({
    waits: { height: 126 },
    // The composer keeps an empty line above its card.
    composer: { marginTop: -28 },
    composerPhone: { marginHorizontal: -8 },
}));
