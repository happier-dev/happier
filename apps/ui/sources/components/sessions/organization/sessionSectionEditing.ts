import { Modal } from '@/modal';
import { describeSessionManagedEnds, needsSessionManagedArchiveConfirmation, readSessionManagedEnds } from '@/components/sessions/actions/sessionManagedEndPresentation';
import { readSessionFolderSubtreeMemberIds } from '@/sync/domains/session/organization/viewState';
import { t } from '@/text';
import { resolveSessionSectionDisplayTitle, type SessionSection } from '@/sync/domains/session/organization/sections';
import { readActionApprovalRequestCreatedError } from '@/sync/ops/actions/actionResult';
import { HappyError } from '@/utils/errors/errors';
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
  if (readActionApprovalRequestCreatedError(error)) return t('toolView.approvalRequested.description');
  return resolveActionExecutionErrorMessage(error,
    fallback ?? (kind === 'folder' ? t('sessionsList.folderCreateFailed') : t('sessionsList.sectionCreateFailed')),
    { closedCodesOnly: true });
}

export function presentSessionFolderWriteFailure(error: unknown): void {
  // The organization writers already say a full pin list or an unavailable Home in the App's words; a bare code is not a sentence.
  const said = error instanceof HappyError && error.message !== error.code ? error.message : null;
  Modal.alert(
    readActionApprovalRequestCreatedError(error) ? t('toolView.approvalRequested.title') : t('common.error'),
    describeSessionFolderWriteFailure(error, 'section', said ?? t('errors.unknownError')),
  );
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

function alertSessionFolderMemberCountUnavailable(): false {
  Modal.alert(t('common.unavailable'), t('sessionsList.folderRemoveCountUnavailable'));
  return false;
}

export async function confirmSessionFolderArchive(
  count: number | undefined,
  { address, viewState }: Readonly<{
    address: Parameters<typeof readSessionFolderSubtreeMemberIds>[1];
    viewState: Parameters<typeof readSessionFolderSubtreeMemberIds>[0];
  }>,
): Promise<boolean> {
  if (count === undefined) return alertSessionFolderMemberCountUnavailable();
  const ends = await readSessionManagedEnds(address.serverId, readSessionFolderSubtreeMemberIds(viewState, address));
  const consequences = needsSessionManagedArchiveConfirmation(ends) ? describeSessionManagedEnds(ends) : [];
  return Modal.confirm(t('sessionsList.sectionArchiveAll'), [t('sessionsList.folderArchiveConfirm', { count }), ...consequences].join('\n\n'),
    { confirmText: t('sessionInfo.archive'), cancelText: t('common.cancel') });
}

/**
 * Remove asks once (P5 F4, lab fFolders-del); a failed write keeps the confirmation open with its reason and Try again
 * (lab fFolders-states 6). A folder (inside a Section or a Project) is deleted: one sentence names
 * its subfolders and counts its sessions that move up into its parent, and that nothing is deleted with it. A Section
 * is removed: the counted sessions return to their projects and its named folders become sections.
 */
export async function confirmSessionSectionRemoval(
  title: string,
  section: SessionSection | undefined,
  folders: readonly SessionSection[],
  directMemberCount: number | undefined,
  remove: () => Promise<void>,
  projectTitle?: string,
): Promise<boolean> {
  if (directMemberCount === undefined) return alertSessionFolderMemberCountUnavailable();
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
        folders: childNames, sessionCount: directMemberCount, parent: parentName,
      }),
      { confirmText: t('sessionsList.deleteFolder'), cancelText: t('common.cancel'), destructive: true, beforeConfirm: remove,
        describeFailure: error => describeSessionFolderWriteFailure(error, 'folder', t('sessionsList.folderDeleteFailed', { name })) },
    );
  }
  const description = t('sessionsList.removeSectionConfirmDescription', { count: directMemberCount });
  return await Modal.confirm(
    t('sessionsList.removeSectionConfirmTitle', { name }),
    childNames.length ? [description, ...childNames].join('\n') : description,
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
