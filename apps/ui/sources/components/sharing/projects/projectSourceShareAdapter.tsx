import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import type { ShareSheetAdapter } from '../shareSheetTypes';

/** Sources expose one audience level; repository, Machine and document grants stay independent. */
export function createProjectSourceShareAdapter(reload?: () => void): ShareSheetAdapter {
    return {
        namespace: 'project-source-share',
        title: t('projects.sources.audience'),
        levels: {
            // A Source grant lets people open the repository with their own Git account: "Can use", not a document's "Can read".
            view: { label: t('projects.sources.canUse'), help: t('projects.sources.canUseHelp') },
            edit: { label: t('shareSheet.documents.levels.canEdit') },
            admin: { label: t('shareSheet.documents.levels.admin') },
        },
        ...(reload ? {
            showLeadingOnDirectorySteps: true,
            sections: ({ idPrefix }) => ({ leading: [{
                kind: 'static', id: 'source-conflict', options: [{
                    id: 'source-conflict', label: t('projects.sources.changed'), disabled: true,
                    content: <SectionContentRow showDivider={false}>
                        <SurfaceStateCard kind="warning" size="line" layout="inline" title={t('projects.sources.changed')}
                            reason={t('projects.sources.changedBody')}
                            action={{ testID: `${idPrefix}project-source-share-reload`, label: t('projects.sources.reload'), onPress: reload }} />
                    </SectionContentRow>,
                }],
            }] }),
        } : {}),
    };
}
