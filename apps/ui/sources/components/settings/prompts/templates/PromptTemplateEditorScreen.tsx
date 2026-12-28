import * as React from 'react';
import { useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';

import { validatePromptInvocationTokenV1, type PromptInvocationEntryV1 } from '@happier-dev/protocol/prompts/library/promptInvocationsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { PromptInvocationCreateOutputSchema, PromptInvocationUpdateOutputSchema, PromptInvocationDeleteOutputSchema } from '@happier-dev/protocol/actions/promptInvocationCreateActionSpecs';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { Modal } from '@/modal';
import { useArtifacts } from '@/sync/domains/state/storage';
import { usePromptLibraryCatalogValue } from '@/sync/store/usePromptLibraryCatalog';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { PromptDocSelectionGroup } from '@/components/settings/prompts/shared/PromptDocSelectionGroup';
import { usePromptEditorDraftField } from '@/components/settings/prompts/shared/usePromptEditorDraftField';
import { PromptEditorHeader } from '@/components/settings/prompts/collection/PromptEditorHeader';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { promptCollectionItemHref, promptCollectionRoot } from '@/components/settings/prompts/collection/promptCollectionModel';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';

type TemplateBehavior = 'insert' | 'insert_on_send' | 'insert_and_send';

function alertTemplateMutationFailure(error: unknown): void {
  Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('promptLibrary.saveError')));
}

function alertRejectedTemplateReceipt(status: Exclude<ReturnType<typeof PromptInvocationUpdateOutputSchema.parse>['status'], 'updated'>): void {
  Modal.alert(t('common.error'), status === 'conflict' ? t('approvals.conflictFailure') : t('promptLibrary.saveError'));
}

/**
 * A slash template's editor in the Templates collection: a saved template (`invocationId`) or the
 * new-template draft (`null`). Saving a draft opens the saved template in its place.
 */
export const PromptTemplateEditorScreen = React.memo((props: Readonly<{ invocationId: string | null }>) => {
  const router = useRouter();
  const navigation = useNavigation();
  const isNew = props.invocationId === null;
  const artifacts = useArtifacts('promptLibrary');
  const scope = useAccountSettingsScope();
  const { executeForPresentation: executeAction, isCurrent: isActionCurrent, ready: actionReady } = useMountedActionExecution(scope);
  const { value: invocations, revision, status, stale } = usePromptLibraryCatalogValue('invocations', scope);
  const scopeKey = scope ? serverAccountScopeKeySuffix(scope) : null;
  const hasInvocations = invocations !== null;
  const canWriteInvocations = actionReady && hasInvocations && status === 'ready' && !stale;

  const existingEntry = React.useMemo(() => {
    if (!props.invocationId) return null;
    return invocations?.entries.find((e) => e.id === props.invocationId) ?? null;
  }, [invocations, props.invocationId]);

  const promptDocs = React.useMemo(
    () => artifacts
      .filter((a) => a.header?.kind === 'prompt_doc.v2')
      .map((artifact) => ({
        id: artifact.id,
        title: typeof artifact.header?.title === 'string'
          ? artifact.header.title
          : artifact.title ?? t('promptLibrary.untitledPrompt'),
      })),
    [artifacts],
  );

  const titleField = usePromptEditorDraftField('');
  const tokenField = usePromptEditorDraftField('');
  const targetField = usePromptEditorDraftField<string>('');
  const behaviorField = usePromptEditorDraftField<TemplateBehavior>('insert');
  const allowArgsField = usePromptEditorDraftField<boolean>(false);
  const {
    value: title,
    setValue: setTitle,
    setPristineValue: setPristineTitle,
  } = titleField;
  const {
    value: token,
    setValue: setToken,
    setPristineValue: setPristineToken,
  } = tokenField;
  const {
    value: targetArtifactId,
    setValue: setTargetArtifactId,
    setPristineValue: setPristineTargetArtifactId,
  } = targetField;
  const {
    value: behavior,
    setValue: setBehavior,
    setPristineValue: setPristineBehavior,
  } = behaviorField;
  const {
    value: allowArgs,
    setValue: setAllowArgs,
    setPristineValue: setPristineAllowArgs,
  } = allowArgsField;
  const [saving, setSaving] = React.useState(false);
  const [tokenError, setTokenError] = React.useState<string | null>(null);
  // Where to go once the save that asked for it has rendered (so the draft is no longer dirty).
  const [pendingHref, setPendingHref] = React.useState<string | null>(null);
  const [targetMenuOpen, setTargetMenuOpen] = React.useState(false);
  const baselineRef = React.useRef<Readonly<{ entry: PromptInvocationEntryV1; revision: number; scopeKey: string }> | null>(null);
  const changed = titleField.changed || tokenField.changed || targetField.changed || behaviorField.changed || allowArgsField.changed;
  const adopt = React.useCallback((entry: PromptInvocationEntryV1 | null, revision: number | 'absent') => {
    baselineRef.current = entry && entry.id === props.invocationId && typeof revision === 'number' && scopeKey
      ? { entry, revision, scopeKey } : null;
    setPristineTitle(entry?.title ?? '');
    setPristineToken(entry?.token ?? '');
    setPristineTargetArtifactId(entry?.target.artifactId ?? '');
    setPristineBehavior(entry?.behavior ?? 'insert');
    setPristineAllowArgs(entry?.allowArgs ?? false);
  }, [props.invocationId, scopeKey, setPristineAllowArgs, setPristineBehavior, setPristineTargetArtifactId, setPristineTitle, setPristineToken]);

  React.useEffect(() => {
    if (!hasInvocations) return;
    const baseline = baselineRef.current;
    if (baseline && baseline.scopeKey === scopeKey && baseline.entry.id === props.invocationId) {
      if (saving || (typeof revision === 'number' && revision < baseline.revision)) return;
      if (changed) {
        // The revision counts every template: a change to another one leaves this draft's review valid.
        if (typeof revision === 'number' && sameStrictJsonValue(existingEntry, baseline.entry)) baselineRef.current = { ...baseline, revision };
        return;
      }
    }
    if (existingEntry || baseline) adopt(existingEntry, revision);
  }, [adopt, changed, existingEntry, hasInvocations, props.invocationId, revision, saving, scopeKey]);

  const draftTitle = useCollectionDraftTitle();
  React.useEffect(() => {
    if (!isNew) return undefined;
    draftTitle.publish(title);
    return () => draftTitle.publish('');
  }, [draftTitle, isNew, title]);

  // Saving makes the fields pristine, so a saved draft opens in its place without asking.
  const dirty = changed;
  const complete = title.trim().length > 0 && token.trim().length > 0 && targetArtifactId.trim().length > 0;
  const canSave = canWriteInvocations && complete && !saving && (isNew || changed);

  const selectTarget = useEventCallback((artifactId: string) => {
    if (!saving) setTargetArtifactId(artifactId);
  });

  const updateToken = React.useCallback((next: string) => {
    setTokenError(null);
    setToken(next);
  }, [setToken]);

  const save = React.useCallback(async (): Promise<boolean> => {
    if (!canWriteInvocations || !invocations || !complete || saving) return false;
    const baseline = baselineRef.current;
    const updating = baseline && baseline.scopeKey === scopeKey && baseline.entry.id === props.invocationId ? baseline : null;
    if (props.invocationId && !updating) return false;

    const validation = validatePromptInvocationTokenV1({ token, entries: invocations.entries,
      excludingInvocationId: props.invocationId,
      actionTokens: listActionSpecs().filter((spec) => spec.surfaces.ui === true).flatMap((spec) => spec.slash?.tokens ?? []),
    });
    if (!validation.ok) {
      setTokenError(validation.reason === 'reserved' ? t('promptLibrary.templateTokenReserved')
        : validation.reason === 'actionCollision' ? t('promptLibrary.templateTokenConflictsWithAction')
        : validation.reason === 'duplicate' ? t('promptLibrary.templateTokenDuplicate') : t('promptLibrary.saveError'));
      return false;
    }
    const rawToken = validation.token;

    try {
      setSaving(true);
      setTargetMenuOpen(false);
      const entry = updating?.entry;
      const fields = {
        token: rawToken,
        title: title.trim(),
        target: entry?.target.artifactId === targetArtifactId.trim()
          ? entry.target
          : { kind: 'doc' as const, artifactId: targetArtifactId.trim() },
        behavior,
        allowArgs,
        availableIn: entry?.availableIn ?? 'global',
      };
      const result = updating
        ? await executeAction('prompts.invocation.update', { ...fields, invocationId: updating.entry.id, expectedRevision: updating.revision })
        : await executeAction('prompts.invocation.create', fields);
      if (!result) return false;
      if (!result.ok) {
        if (!isActionApprovalDeclinedErrorCode(result.errorCode)) alertTemplateMutationFailure(result);
        return false;
      }
      const receipt = (props.invocationId ? PromptInvocationUpdateOutputSchema : PromptInvocationCreateOutputSchema).parse(result.result);
      if (!isActionCurrent()) return false;
      if (receipt.status !== 'updated') {
        alertRejectedTemplateReceipt(receipt.status);
        return false;
      }
      adopt({ ...fields, id: receipt.invocationId, token: receipt.token }, receipt.revision);
      if (!props.invocationId) setPendingHref(promptCollectionItemHref('template', receipt.invocationId));
      return true;
    } catch (error) {
      if (isActionCurrent()) alertTemplateMutationFailure(error);
      return false;
    } finally {
      setSaving(false);
    }
  }, [adopt, allowArgs, behavior, canWriteInvocations, complete, executeAction, invocations, isActionCurrent, props.invocationId, saving, scopeKey, targetArtifactId, title, token]);

  const leave = React.useCallback(() => setPendingHref(promptCollectionRoot('template')), []);
  React.useEffect(() => {
    if (!pendingHref) return;
    setPendingHref(null);
    router.replace(pendingHref as never);
  }, [pendingHref, router]);
  const discard = React.useCallback(() => {
    setTokenError(null);
    adopt(existingEntry, revision);
  }, [adopt, existingEntry, revision]);
  useUnsavedDraftNavigationGuard({
    navigation,
    isDirty: dirty,
    onDiscard: discard,
    onSave: save,
    onLeave: leave,
    tag: 'PromptTemplateEditorScreen.leave',
  });

  const remove = React.useCallback(async () => {
    const baseline = baselineRef.current;
    if (!props.invocationId || !canWriteInvocations || !baseline
        || baseline.scopeKey !== scopeKey || baseline.entry.id !== props.invocationId) return;
    try {
      const result = await executeAction('prompts.invocation.delete', { invocationId: props.invocationId, expectedRevision: baseline.revision });
      if (!result) return;
      if (!result.ok) {
        if (!isActionApprovalDeclinedErrorCode(result.errorCode)) alertTemplateMutationFailure(result);
        return;
      }
      const receipt = PromptInvocationDeleteOutputSchema.parse(result.result);
      if (!isActionCurrent()) return;
      if (receipt.status !== 'updated') {
        alertRejectedTemplateReceipt(receipt.status);
        return;
      }
      discard();
      leave();
    } catch (error) {
      if (isActionCurrent()) alertTemplateMutationFailure(error);
    }
  }, [canWriteInvocations, discard, executeAction, isActionCurrent, leave, props.invocationId, scopeKey]);

  const menuActions = React.useMemo((): readonly PageHeaderMenuAction[] => (props.invocationId
    ? [{ id: 'delete', testID: 'promptTemplate.delete', title: t('common.delete'), onSelect: remove }]
    : [{ id: 'discard', testID: 'promptTemplate.discard', title: t('common.discard'), onSelect: () => { discard(); leave(); } }]),
  [discard, leave, props.invocationId, remove]);

  const behaviorOptions = React.useMemo(() => [
    { id: 'insert' as const, label: t('promptLibrary.templateBehaviorInsert'), description: t('promptLibrary.surface.behaviorInsertDescription') },
    { id: 'insert_on_send' as const, label: t('promptLibrary.templateBehaviorInsertOnSend'), description: t('promptLibrary.surface.behaviorInsertOnSendDescription') },
    { id: 'insert_and_send' as const, label: t('promptLibrary.templateBehaviorInsertAndSend'), description: t('promptLibrary.surface.behaviorInsertAndSendDescription') },
  ], []);

  return (
    <ItemList keyboardShouldPersistTaps="handled">
      <PromptEditorHeader
        testID="promptTemplate.header"
        mark="lightning"
        title={title.trim() || (isNew ? t('promptLibrary.newTemplate') : existingEntry?.title ?? t('promptLibrary.newTemplate'))}
        description={t('promptLibrary.surface.templateEditorDescription')}
        saveTestID="promptTemplate.save"
        saveDisabled={!canSave}
        saving={saving}
        onSave={() => { void save(); }}
        menuActions={menuActions}
      />

      <ItemGroup title={t('promptLibrary.surface.templateSection')} description={t('promptLibrary.surface.templateSectionDescription')}>
        <Item
          title={t('promptLibrary.surface.nameTitle')}
          accessoryLayout="adaptive"
          showChevron={false}
          rightElement={(
            <FieldTextInput
              testID="promptTemplate.title"
              editable={!saving}
              value={title}
              onChangeText={setTitle}
              accessibilityLabel={t('promptLibrary.surface.nameTitle')}
              autoCapitalize="sentences"
              autoFocus={isNew}
            />
          )}
        />
        <Item
          title={t('promptLibrary.templateTokenLabel')}
          subtitle={t('promptLibrary.surface.tokenDescription')}
          accessoryLayout="adaptive"
          showChevron={false}
          rightElement={(
            <FieldTextInput
              testID="promptTemplate.token"
              editable={!saving}
              value={token}
              onChangeText={updateToken}
              accessibilityLabel={t('promptLibrary.templateTokenLabel')}
              placeholder={t('promptLibrary.tokenPlaceholder')}
              autoCapitalize="none"
              monospace
              error={tokenError}
            />
          )}
        />
      </ItemGroup>

      <PromptDocSelectionGroup
        promptDocs={promptDocs}
        selectedArtifactId={targetArtifactId}
        onSelect={selectTarget}
        disabled={saving}
        menuOpen={!saving && targetMenuOpen}
        onMenuOpenChange={setTargetMenuOpen}
      />

      <ItemGroup title={t('promptLibrary.templateBehavior')} description={t('promptLibrary.surface.behaviorSectionDescription')}>
        <SegmentedChoiceItem<TemplateBehavior>
          title={t('promptLibrary.surface.behaviorTitle')}
          options={behaviorOptions}
          disabled={saving}
          value={behavior}
          onChange={setBehavior}
          testIDPrefix="promptTemplate.behavior"
        />
        <Item
          testID="promptTemplate.allowArgs"
          title={t('promptLibrary.templateAllowArgs')}
          subtitle={t('promptLibrary.templateAllowArgsSubtitle')}
          rightElement={<Switch disabled={saving} value={allowArgs} onValueChange={setAllowArgs} />}
          showChevron={false}
        />
      </ItemGroup>
    </ItemList>
  );
});

PromptTemplateEditorScreen.displayName = 'PromptTemplateEditorScreen';
