import * as React from 'react';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useUnsavedChangesBeforeRemoveGuard } from './useUnsavedChangesBeforeRemoveGuard';
import { promptUnsavedChangesAlert } from '@/utils/ui/promptUnsavedChangesAlert';

/** A route and its Add modal bind the same unsaved decision to their dismissal surfaces. */
export function useAuthoringDraftExitGuard(params: Readonly<{
  isDirty: boolean;
  isDirtyRef: React.MutableRefObject<boolean>;
  onDiscard: () => void;
  onSave?: () => Promise<boolean>;
  canSave?: () => boolean;
  onContinue: (action: unknown) => void;
  message?: string;
}>) {
  const ignoreRef = React.useRef(false);
  const requestDecision = React.useCallback(() => promptUnsavedChangesAlert(
    (title, message, buttons) => Modal.alert(title, message, buttons), {
      title: t('common.discardChanges'), message: params.message ?? t('common.unsavedChangesWarning'), discardText: t('common.discard'),
      ...(params.onSave && (params.canSave?.() ?? true) ? { saveText: t('common.save') } : {}), keepEditingText: t('common.keepEditing'),
    }), [params.canSave, params.message, params.onSave]);
  const runExit = useUnsavedChangesBeforeRemoveGuard({ ...params, ignoreRef, requestDecision, tag: 'AuthoringDraft.beforeRemove' });
  const requestExit = React.useCallback(() => runExit(), [runExit]);
  return { requestExit, ignoreRef };
}
