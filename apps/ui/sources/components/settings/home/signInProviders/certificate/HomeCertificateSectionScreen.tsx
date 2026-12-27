import * as React from 'react';

import { useNavigation } from '@/components/appShell/workspace/destinationRoute';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { useHomeSettingsWithCompanion } from '@/hooks/home/useHomeSettingsWithCompanion';
import { homeReachabilityRead } from '@/sync/engine/home/governance/homeAdministrationReads';
import { t } from '@/text';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';

import { HomeAdministrationSection } from '../../governance/HomeAdministrationSection';
import type { HomeAdministrationContext } from '../../governance/homeAdministrationContext';
import { hasOtherHomeCertificateDraftOwner } from './homeCertificateDraft';
import { homeCertificateSectionDescription, homeCertificateSectionTitle } from './homeCertificatePresentation';
import { isHomeCertificateSectionId, type HomeCertificateSectionId } from './homeCertificateSettings';
import { HomeCertificateSaveBar } from './HomeCertificatePlatformRow';
import { HomeCertificateReachContext, useHomeCertificateReachOf } from './homeCertificateReach';
import { HomeCertificateSectionBody } from './HomeCertificateSections';
import { useHomeCertificateEditor } from './useHomeCertificateEditor';

const SectionPage = React.memo(function SectionPage(props: Readonly<{ context: HomeAdministrationContext; section: HomeCertificateSectionId }>) {
    const { context, section } = props;
    const home = useHomeSettingsWithCompanion(context.scope, context.projection.capabilities.viewAdministration, section === 'gateway' ? homeReachabilityRead : null);
    const editor = useHomeCertificateEditor(context, home);
    const navigation = useNavigation();
    useUnsavedDraftNavigationGuard({
        navigation,
        isDirty: editor.dirty,
        onDiscard: editor.cancel,
        canLeaveHistoryWithoutDiscard: () => hasOtherHomeCertificateDraftOwner(context.scope),
        tag: 'HomeCertificateSectionScreen.beforeRemove',
    });
    const reach = useHomeCertificateReachOf(home);
    const testID = `home-certificate-page:${section}`;
    if (!editor.entries) {
        return (
            <ItemGroup header="none">
                <ItemLoadStateRows
                    testID={testID}
                    state={home.failure
                        ? { kind: 'failed', reason: t('homeSettings.page.loadFailed'), onRetry: () => { void home.reload(); }, homeServerIds: [context.scope.serverId] }
                        : { kind: 'loading' }}
                    accessibilityLabel={homeCertificateSectionTitle(section)}
                />
            </ItemGroup>
        );
    }
    return (
        <HomeCertificateReachContext.Provider value={reach}>
        <ItemGroup header="none">
            <SectionContentRow>
                <HomeCertificateSectionBody
                    section={section}
                    context={context}
                    serverId={context.scope.serverId}
                    editor={editor}
                    entries={editor.entries}
                    projection={context.projection}
                    testID={`${testID}.body`}
                />
            </SectionContentRow>
            <SectionContentRow showDivider={false}>
                <HomeCertificateSaveBar editor={editor} testID={testID} />
            </SectionContentRow>
        </ItemGroup>
        </HomeCertificateReachContext.Provider>
    );
});

/**
 * One Certificate setting as its own page on a phone (owner decision, Plan 2 U1): the same content as the wide row's
 * body, staging into the Home's one certificate draft. Back keeps the draft for the card it came from; Save and Cancel
 * here end it for both. When no other editor holds the draft, departing offers the shared discard decision.
 */
export function HomeCertificateSectionScreen(props: Readonly<{ serverId: string; section: string }>) {
    const section = isHomeCertificateSectionId(props.section) ? props.section : 'gateway';
    return (
        <HomeAdministrationSection
            serverId={props.serverId}
            title={homeCertificateSectionTitle(section)}
            description={homeCertificateSectionDescription(section)}
        >
            {(context) => <SectionPage context={context} section={section} />}
        </HomeAdministrationSection>
    );
}
