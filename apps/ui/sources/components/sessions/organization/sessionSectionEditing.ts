import { Modal } from '@/modal';
import { t } from '@/text';
import { getStorage } from '@/sync/domains/state/storageStore';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { resolveSessionSectionDisplayTitle, type SessionSection } from '@/sync/domains/session/organization/sections';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { resolveSessionSectionArchiveOutcome } from './sessionSectionArchiveOutcome';

/**
 * The person's answers for a section's definition writes, shared by the list's group menu and the
 * Settings organizer. Each caller writes the answer through the section Actions on its own Home.
 */

/**
 * Why a section or folder write failed, said where it happened (lab `fFolders-states`): the owner's typed cause when it
 * names one the person can act on, otherwise the write's own sentence. Never the transport's prose ("Failed to fetch").
 */
export function describeSessionFolderWriteFailure(error: unknown, kind: 'section' | 'folder', fallback?: string): string {
  return resolveActionExecutionErrorMessage(error,
    fallback ?? (kind === 'folder' ? t('sessionsList.folderCreateFailed') : t('sessionsList.sectionCreateFailed')),
    { closedCodesOnly: true });
}

/** New (no current name) or rename. Null when the person cancels, clears the name or keeps it. */
export async function requestSessionSectionName(
  currentName: string | null,
  kind: 'section' | 'folder' = 'section',
  beforeConfirm?: (name: string) => Promise<void>,
): Promise<string | null> {
  const renaming = currentName !== null;
  const name = await Modal.prompt(
    renaming ? t('common.rename') : kind === 'folder' ? t('sessionsList.newFolderDefaultName') : t('sessionsList.newSection'),
    undefined,
    {
      ...(renaming ? { defaultValue: currentName } : {}),
      placeholder: kind === 'folder' ? t('sessionsList.folderNamePlaceholder') : t('sessionsList.sectionNamePlaceholder'),
      confirmText: renaming ? t('common.rename') : t('common.create'),
      ...(beforeConfirm ? { beforeConfirm: async (value: string) => {
        const trimmed = value.trim();
        if (trimmed && trimmed !== currentName) await beforeConfirm(trimmed);
      }, describeFailure: (error: unknown) => describeSessionFolderWriteFailure(error, kind) } : {}),
    },
  );
  const trimmed = name?.trim();
  return trimmed && trimmed !== currentName ? trimmed : null;
}

/** Keep the name in the shared prompt until the create Action acknowledges it. */
export async function createSessionFolderWithPrompt<T>(
  create: (name: string) => Promise<T>,
  kind: 'section' | 'folder' = 'section',
): Promise<T | null> {
  let created: T | null = null;
  await requestSessionSectionName(null, kind, async (name) => { created = await create(name); });
  return created;
}

export function readSessionFolderMemberNames(serverId: string, memberKeys: readonly string[] | undefined): readonly string[] {
  if (!memberKeys?.length) return [];
  const members = new Set(memberKeys);
  const rows = readSessionListRowsForServerId(getStorage().getState().sessionListRowsByServerId, serverId);
  return Object.values(rows ?? {}).flatMap(row =>
    members.has(buildSessionOrganizationSessionKey(serverId, row.id)) ? [getSessionName(row, serverId)] : []);
}

export function confirmSessionFolderArchive(title: string, count: number | undefined): Promise<boolean> {
  return Modal.confirm(t('sessionsList.sectionArchiveAll'),
    count === undefined ? title : t('sessionsList.folderArchiveConfirm', { count }),
    { confirmText: t('sessionInfo.archive'), cancelText: t('common.cancel') });
}

/**
 * Remove asks once (P5 F4, lab fFolders-del); a failed write keeps the confirmation open with its reason and Try again
 * (lab fFolders-states 6). A folder (inside a Section or a Project) is deleted: one sentence names
 * its subfolders and counts its sessions that move up into its parent, and that nothing is deleted with it. A Section
 * is removed: its sessions return to their projects. Both confirm with the destructive verb they name.
 */
export async function confirmSessionSectionRemoval(
  title: string,
  section: SessionSection | undefined,
  folders: readonly SessionSection[],
  sessionNames: readonly string[],
  remove: () => Promise<void>,
  projectTitle?: string,
): Promise<boolean> {
  const name = title || t('common.unavailable');
  const parent = folders.find(folder => folder.address.serverId === section?.address.serverId
    && folder.address.sectionId === section?.parentId);
  const parentName =
    parent ? resolveSessionSectionDisplayTitle(parent.display) : projectTitle;
  const childNames = section ? folders.filter(folder => folder.address.serverId === section.address.serverId
    && folder.parentId === section.address.sectionId).map(folder => resolveSessionSectionDisplayTitle(folder.display)) : [];
  if (parentName) {
    return await Modal.confirm(
      t('sessionsList.deleteFolderConfirmTitle', { name }),
      // The sentence names the subfolders and counts the sessions; listing them again under it reads as stray text.
      t('sessionsList.deleteFolderConfirmDescription', {
        folders: childNames, sessionCount: sessionNames.length, name, parent: parentName,
      }),
      { confirmText: t('sessionsList.deleteFolder'), cancelText: t('common.cancel'), destructive: true, beforeConfirm: remove,
        describeFailure: error => describeSessionFolderWriteFailure(error, 'folder', t('sessionsList.folderDeleteFailed', { name })) },
    );
  }
  const contents = [...childNames, ...sessionNames];
  const description = t('sessionsList.removeSectionConfirmDescription');
  return await Modal.confirm(
    t('sessionsList.removeSectionConfirmTitle', { name }),
    contents.length ? [description, ...contents].join('\n') : description,
    { confirmText: t('sessionsList.removeSection'), cancelText: t('common.cancel'), destructive: true, beforeConfirm: remove,
      describeFailure: error => describeSessionFolderWriteFailure(error, 'section', t('sessionsList.sectionRemoveFailed', { name })) },
  );
}

/** Keep the completion message for partial or unknown Archive all outcomes. */
export function presentSessionSectionArchiveOutcome(result: unknown): void {
  const outcome = resolveSessionSectionArchiveOutcome(result);
  if (!outcome) return;
  Modal.alert(
    t('sessionsList.sectionArchivePartialTitle'),
    outcome.total === null
      ? t('sessionsList.sectionArchiveUnknown')
      : outcome.recovery === 'stop_sessions'
        ? t('sessionsList.sectionArchiveNeedsStop', {
            archived: outcome.archived,
            total: outcome.total,
          })
        : t('sessionsList.sectionArchivePartial', {
            archived: outcome.archived,
            total: outcome.total,
          }),
  );
}
