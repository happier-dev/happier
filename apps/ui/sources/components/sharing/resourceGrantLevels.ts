import type { ResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { t } from '@/text';
import type { ShareLevelPresentation } from './shareSheetTypes';

/** What each level means, in the words of the resource's own Share window; its approval card reads the same. */
export function discussionGrantLevel(level: ResourceAccessLevelV1): ShareLevelPresentation {
  switch (level) {
    case 'view': return { label: t('session.collaboration.discussion.participants.canRead') };
    case 'edit': return { label: t('session.collaboration.discussion.participants.canPost') };
    case 'admin': return { label: t('session.collaboration.discussion.invite.canManage') };
  }
}

export function sharedFolderGrantLevel(level: ResourceAccessLevelV1): ShareLevelPresentation & Readonly<{ help: string }> {
  switch (level) {
    case 'view': return { label: t('shareSheet.levels.canView'), help: t('shareSheet.folders.help.view') };
    case 'edit': return { label: t('shareSheet.folders.levels.canEdit'), help: t('shareSheet.folders.help.edit') };
    case 'admin': return { label: t('shareSheet.folders.levels.admin'), help: t('shareSheet.folders.help.admin') };
  }
}

export function taskGrantLevel(level: Exclude<ResourceAccessLevelV1, 'admin'>): ShareLevelPresentation {
  return level === 'view' ? { label: t('shareSheet.levels.canView'), help: t('shareSheet.tasks.help.view') }
    : { label: t('shareSheet.tasks.levels.canEdit'), help: t('shareSheet.tasks.help.edit') };
}
