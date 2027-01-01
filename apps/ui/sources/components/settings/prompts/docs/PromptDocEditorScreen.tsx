import { DEMO_UNAVAILABLE, isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';

import { isActionApprovalDeclinedErrorCode, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { type PromptDocRevisionV1 } from '@happier-dev/protocol/prompts/library/promptDocV2';
import { readPromptDocInLibrary, type PromptLibraryStoredArtifact } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import { ArtifactOrganizationMutationFailureV1 } from '@happier-dev/protocol/prompts/library/promptFolderActionsV1';
import { resolveArtifactOrganizationHeaderV1, type ArtifactOrganizationHeaderV1 } from '@happier-dev/protocol/artifacts/artifactOrganizationV1';
import { captureLazyActionAccountContext, readLockedArtifact, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { createUiPromptLibraryArtifactStore } from '@/sync/ops/promptLibrary/promptLibraryArtifactStore';
import { createPromptDoc, updatePromptDoc } from '@/sync/ops/promptLibrary/promptDocs';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { t } from '@/text';
import { useSetting } from '@/sync/domains/state/storage';
import { usePromptLibraryCatalogValue } from '@/sync/store/usePromptLibraryCatalog';
import type { CodeEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
import { MarkdownCodeEditorField } from '@/components/ui/markdown/editor/MarkdownCodeEditorField';
import { ArtifactNotFound } from '@/components/artifacts/ArtifactNotFound';
import { artifactKindLabel } from '@/components/artifacts/artifactKindPresentation';
import { useArtifactAudienceWake } from '@/components/artifacts/useArtifactAudience';
import { useLockedArtifact, type LockedArtifact } from '@/components/artifacts/useLockedArtifact';
import { ArtifactCreateOwnerField } from '@/components/artifacts/owner/ArtifactCreateOwnerField';
import { teamSharedKindPath } from '@/components/settings/teams/teamsRoutes';
import { showArtifactCopyDestinationSheet } from '@/components/artifacts/owner/ArtifactCopyDestinationSheet';
import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { canDeleteArtifactV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { Text } from '@/components/ui/text/Text';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { useSavedDocumentReview } from '@/components/artifacts/review/useSavedDocumentReview';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { canShareArtifact, shareArtifactFrom } from '@/components/artifacts/useArtifactOperations';
import { Modal } from '@/modal';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ToolDiffView } from '@/components/tools/shell/presentation/ToolDiffView';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';
import { presentArtifactFolderSelection } from '@/components/artifacts/presentArtifactFolderSelection';
import { presentActionInputForm } from '@/components/plugins/actions/presentActionInputForm';
import { PromptTagsFieldRow } from '@/components/settings/prompts/shared/PromptOrganizationFields';
import { usePromptEditorDraftField } from '@/components/settings/prompts/shared/usePromptEditorDraftField';
import { PromptEditorHeader } from '@/components/settings/prompts/collection/PromptEditorHeader';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { promptCollectionItemHref, promptCollectionRoot } from '@/components/settings/prompts/collection/promptCollectionModel';
import { usePromptLibraryEntryActions } from '@/components/settings/prompts/collection/usePromptLibraryEntryActions';
import { usePromptLibraryEntryMeta } from '@/components/settings/prompts/collection/usePromptLibraryEntryMeta';
import { findPromptFolderById, formatPromptTags, normalizePromptTags } from '@/sync/ops/promptLibrary/promptFolders';

type EditorDocument = Readonly<{ artifact: PromptLibraryStoredArtifact; title: string; markdown: string }>;

async function readEditorDocument(store: ReturnType<typeof createUiPromptLibraryArtifactStore>, artifactId: string, signal?: AbortSignal) {
  const artifact = await store.read(artifactId, { signal });
  if (!artifact) return null;
  // The same observed read supplies the displayed fields and the revision a save may use.
  const document = await readPromptDocInLibrary({ store: { read: async () => artifact }, artifactId, signal });
  if (!document.ok) throw new Error(document.errorCode);
  return { artifact, document };
}

const styles = StyleSheet.create((theme) => ({
  conflict: {
    marginBottom: theme.space.s8,
  },
  // The field sits in its section like every other editor host (Skills): no frame of its own inside the sheet.
  editorContainer: {
    minHeight: 360,
  },
}));

/**
 * A prompt's editor in the Prompts collection: a saved prompt (`artifactId`) or the new-prompt draft
 * (`null`). Saving a draft opens the saved prompt in its place; saving a prompt keeps it open.
 */
export const PromptDocEditorScreen = React.memo((props: Readonly<{ artifactId: string | null; serverId?: string | null; fromTeam?: TeamAddress | null }>) => {
  const router = useRouter();
  const navigation = useNavigation();
  const isNew = props.artifactId === null;
  const activeScope = useAccountSettingsScope();
  const targetServerId = props.serverId?.trim() || activeScope?.serverId;
  const targetActiveAccountId = targetServerId === activeScope?.serverId ? activeScope?.accountId : undefined;
  const [editingScope, setEditingScope] = React.useState<ServerAccountScope | null>(null);
  const { execute } = useMountedActionExecution(editingScope);
  const accountRef = React.useRef<LazyActionAccountContext | null>(null);
  const documentRef = React.useRef<EditorDocument | null>(null);
  const revisionRef = React.useRef<PromptDocRevisionV1 | null>(null);
  const { value: promptFoldersV1, status: foldersStatus, stale: foldersStale } = usePromptLibraryCatalogValue('folders', editingScope);
  const wrapLinesInDiffs = useSetting('wrapLinesInDiffs');
  const assertEditingAccountCurrent = React.useCallback(() => {
    if (!accountRef.current) throw new Error('action_account_scope_changed');
    accountRef.current.assertCurrent();
  }, []);
  const entryActions = usePromptLibraryEntryActions(editingScope, { expectedRevision: revisionRef.current ?? undefined,
    assertCurrent: assertEditingAccountCurrent });
  const entryMeta = usePromptLibraryEntryMeta(props.artifactId, { artifact: documentRef.current?.artifact });
  // This page is where the Document is written; its saved version has the page where it is read, reviewed and accepted.
  const savedVersion = props.artifactId ? revisionRef.current?.bodyVersion : undefined;
  const meta = React.useMemo(() => props.artifactId && editingScope && savedVersion !== undefined ? [...entryMeta, {
    key: 'version', testID: 'promptDoc.version', text: t('artifacts.browser.history.version', { n: savedVersion }),
    accessibilityLabel: t('documentReview.see', { version: savedVersion }),
    onPress: () => router.push(artifactViewRoute(props.artifactId!, { serverId: editingScope.serverId, bodyVersion: savedVersion }) as never),
  }] : entryMeta, [editingScope, entryMeta, props.artifactId, router, savedVersion]);
  const [isLoading, setIsLoading] = React.useState<boolean>(Boolean(props.artifactId));
  // A Demo refusal keeps its typed code so the card presents the shared copy.
  const [loadFailure, setLoadFailure] = React.useState<Readonly<{ code: string | null; locked?: LockedArtifact }> | null>(null);
  const loadFailed = loadFailure !== null;
  const [notFound, setNotFound] = React.useState(false);
  const [readAttempt, setReadAttempt] = React.useState(0);
  const titleField = usePromptEditorDraftField('');
  const markdownField = usePromptEditorDraftField('');
  const folderField = usePromptEditorDraftField<string | null>(null);
  const tagsField = usePromptEditorDraftField('');
  const {
    value: title,
    setValue: setTitle,
    setPristineValue: setPristineTitle,
    applyExternalValue: applyExternalTitle,
    acknowledgeValue: acknowledgeTitle,
  } = titleField;
  const {
    value: markdown,
    setValue: setMarkdown,
    setPristineValue: setPristineMarkdown,
    applyExternalValue: applyExternalMarkdown,
    acknowledgeValue: acknowledgeMarkdown,
  } = markdownField;
  const {
    value: folderId,
    setValue: setFolderId,
    setPristineValue: setPristineFolderId,
    applyExternalValue: applyExternalFolderId,
    acknowledgeValue: acknowledgeFolderId,
  } = folderField;
  const {
    value: tagsText,
    setValue: setTagsText,
    setPristineValue: setPristineTagsText,
    applyExternalValue: applyExternalTagsText,
    acknowledgeValue: acknowledgeTagsText,
  } = tagsField;
  const [saving, setSaving] = React.useState(false);
  const [owner, setOwner] = React.useState<ArtifactTeamOwner | undefined>(() =>
    props.fromTeam ? { kind: 'team', teamId: props.fromTeam.teamId } : undefined);
  // A save refused because the document changed after this draft's reviewed revision (plan 61): the
  // draft stays; reviewing loads the current version beside it and makes the next save an informed one.
  const [conflict, setConflict] = React.useState<null | Readonly<{ phase: 'detected' }> | Readonly<{ phase: 'reviewing'; title: string; markdown: string }>>(null);
  // Where to go once the save that asked for it has rendered (so the draft is no longer dirty).
  const [pendingHref, setPendingHref] = React.useState<string | null>(null);
  // Flushed before reading `markdown` on save so the latest rich/raw edit (which
  // may still be debounced inside the active editor surface) is captured.
  const editorRef = React.useRef<CodeEditorHandle | null>(null);
  const promptFoldersRef = React.useRef(promptFoldersV1);
  promptFoldersRef.current = promptFoldersV1;
  const loadedArtifactIdRef = React.useRef<string | null>(null);
  const [hasResolvedOrganization, setHasResolvedOrganization] = React.useState(false);

  const applyArtifactState = React.useCallback((artifactId: string | null, options?: Readonly<{ preserveDirty?: boolean }>) => {
    if (!artifactId) {
      loadedArtifactIdRef.current = null;
      setHasResolvedOrganization(false);
      setPristineTitle('');
      setPristineMarkdown('');
      setPristineFolderId(null);
      setPristineTagsText('');
      return;
    }

    const next = documentRef.current;
    let organization: ArtifactOrganizationHeaderV1 | null = null;
    if (next && promptFoldersRef.current) {
      try {
        organization = resolveArtifactOrganizationHeaderV1({ artifactId, header: next.artifact.header ?? {},
          owned: next.artifact.owned === true, organization: promptFoldersRef.current });
      } catch { /* Unavailable organization does not discard the admitted document. */ }
    }
    setHasResolvedOrganization(organization !== null);
    const headerTitle = next?.title;
    const headerTags = organization?.tags ?? [];
    const nextTitle = headerTitle ?? '';
    const nextMarkdown = next?.markdown ?? '';
    const nextFolderId = organization?.folderId ?? null;
    const nextTagsText = formatPromptTags(headerTags);

    if (options?.preserveDirty === true) {
      applyExternalTitle(nextTitle, { preserveDirty: true });
      applyExternalMarkdown(nextMarkdown, { preserveDirty: true });
      applyExternalFolderId(nextFolderId, { preserveDirty: true });
      applyExternalTagsText(nextTagsText, { preserveDirty: true });
    } else {
      setPristineTitle(nextTitle);
      setPristineMarkdown(nextMarkdown);
      setPristineFolderId(nextFolderId);
      setPristineTagsText(nextTagsText);
    }
    loadedArtifactIdRef.current = artifactId;
  }, [applyExternalFolderId, applyExternalMarkdown, applyExternalTagsText, applyExternalTitle, setPristineFolderId, setPristineMarkdown, setPristineTagsText, setPristineTitle]);

  const readAgain = React.useCallback(() => setReadAttempt(attempt => attempt + 1), []);
  const locked = useLockedArtifact({ homeId: targetServerId ?? null, artifactId: props.artifactId, locked: loadFailure?.locked ?? null, readAgain });

  React.useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    let context: LazyActionAccountContext | null = null;
    let retirement: Readonly<{ dispose(): void }> | null = null;
    accountRef.current = null;
    documentRef.current = null;
    revisionRef.current = null;
    setEditingScope(null);
    applyArtifactState(null);
    setIsLoading(true);
    setLoadFailure(null);
    setNotFound(false);

    (async () => {
      try {
        if (!targetServerId) throw new Error('action_home_not_found');
        context = await captureLazyActionAccountContext(targetServerId, controller.signal);
        if (cancelled) { context.dispose(); return; }
        accountRef.current = context;
        retirement = context.accountLifetime.onRetire(() => {
          if (cancelled) return;
          accountRef.current = null; documentRef.current = null; revisionRef.current = null;
          setEditingScope(null); applyArtifactState(null); setIsLoading(false); setLoadFailure({ code: null });
        });
        context.assertCurrent();
        setEditingScope({ serverId: context.serverId, accountId: context.accountId });
        if (props.artifactId) {
          const store = createUiPromptLibraryArtifactStore(context.workflowArtifacts, context);
          const current = await readEditorDocument(store, props.artifactId, controller.signal);
          if (!current) {
            if (!cancelled) setNotFound(true);
            return;
          }
          const { artifact, document } = current;
          context.assertCurrent();
          if (cancelled) return;
          documentRef.current = { artifact, title: document.title, markdown: document.markdown };
          revisionRef.current = document.revision;
          applyArtifactState(props.artifactId);
        }
      } catch (error) {
        if (!cancelled) {
          const row = readLockedArtifact(error);
          accountRef.current = null; setEditingScope(null);
          setLoadFailure({ code: isDemoUnavailable(error) ? DEMO_UNAVAILABLE : null, ...(row ? { locked: row } : {}) });
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort(); retirement?.dispose(); context?.dispose();
    };
  }, [applyArtifactState, props.artifactId, targetServerId, targetActiveAccountId, readAttempt]);

  React.useEffect(() => {
    if (!props.artifactId || loadedArtifactIdRef.current !== props.artifactId) return;
    applyArtifactState(props.artifactId, { preserveDirty: true });
  }, [applyArtifactState, promptFoldersV1, props.artifactId]);

  const draftTitle = useCollectionDraftTitle();
  React.useEffect(() => {
    if (!isNew) return undefined;
    draftTitle.publish(title);
    return () => draftTitle.publish('');
  }, [draftTitle, isNew, title]);

  const changed = titleField.changed || markdownField.changed || folderField.changed || tagsField.changed;
  const wake = useArtifactAudienceWake(editingScope?.serverId ?? null, props.artifactId);
  const canFollowPeer = React.useEffectEvent(() =>
    !changed && !saving && (editorRef.current?.getValue() ?? markdown) === markdown);
  React.useEffect(() => {
    const account = accountRef.current;
    const artifactId = props.artifactId;
    const reviewed = revisionRef.current;
    if (!wake || !artifactId || !account || !reviewed || !canFollowPeer()) return;
    const controller = new AbortController();
    const store = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account);
    void readEditorDocument(store, artifactId, controller.signal).then(current => {
      if (controller.signal.aborted || accountRef.current !== account || !account.accountLifetime.isCurrent()
          || revisionRef.current !== reviewed || !canFollowPeer()) return;
      if (!current) {
        documentRef.current = null;
        revisionRef.current = null;
        setNotFound(true);
        return;
      }
      const { artifact, document } = current;
      documentRef.current = { artifact, title: document.title, markdown: document.markdown };
      revisionRef.current = document.revision;
      applyArtifactState(artifactId);
    }, () => {
      // A failed refresh leaves the last reviewed version available.
    });
    return () => controller.abort();
  }, [applyArtifactState, props.artifactId, wake]);
  // A draft is dirty once anything was typed; saving makes its values pristine, so the saved
  // draft can open in its place without asking.
  const dirty = changed;
  const currentArtifact = documentRef.current?.artifact;
  const canEdit = isNew || (currentArtifact !== undefined && readArtifactAccessCapabilities(currentArtifact).canEdit);
  const deletingAllowed = currentArtifact !== undefined && canDeleteArtifactV1(currentArtifact);
  const privateOrganization = !isNew || owner === undefined;
  const organizationAvailable = privateOrganization && promptFoldersV1 !== null && foldersStatus === 'ready' && !foldersStale
    && (isNew || hasResolvedOrganization);
  const canSave = canEdit
    && title.trim().length > 0 && !saving && !isLoading && (isNew || changed);

  const chooseFolder = React.useCallback(async () => {
    const account = accountRef.current;
    if (!account) return;
    const isCurrent = () => accountRef.current === account;
    const selected = await presentArtifactFolderSelection({
      host: account, signal: account.invocationSignal, folderId,
      isCurrent, present: presentActionInputForm,
    });
    if (selected.kind === 'artifactFolder' && isCurrent()) setFolderId(selected.folderId);
  }, [folderId, setFolderId]);

  const save = React.useCallback(async (): Promise<boolean> => {
    if (!canEdit || title.trim().length === 0 || saving) return false;
    if (privateOrganization && !organizationAvailable && (isNew
      ? folderId !== null || normalizePromptTags(tagsText).length > 0
      : folderField.changed || tagsField.changed)) {
      Modal.alert(t('common.error'), t('promptLibrary.saveError'));
      return false;
    }

    const account = accountRef.current;
    const expectedRevision = revisionRef.current;
    let submittedMarkdown: string | null = null;
    try {
      setSaving(true);
      if (!account) throw new Error('action_account_scope_changed');
      account.assertCurrent();
      // Flush any debounced edit out of the active editor surface, then read the
      // freshest markdown from its handle (state may not have caught up yet).
      await editorRef.current?.flushPendingChange();
      const latestMarkdown = editorRef.current?.getValue() ?? markdown;
      submittedMarkdown = latestMarkdown;
      const organization: ArtifactOrganizationHeaderV1 = organizationAvailable
        ? { folderId, tags: normalizePromptTags(tagsText) }
        : {};
      if (!props.artifactId) {
        const artifactId = await createPromptDoc({ title: title.trim(), markdown: latestMarkdown, ...organization, ...(owner ? { owner } : {}),
          serverId: account.serverId, expectedAccountId: account.accountId, executeAction: execute });
        if (accountRef.current !== account) throw new Error('action_account_scope_changed');
        account.assertCurrent();
        setPristineTitle(title);
        setPristineMarkdown(latestMarkdown);
        if (organizationAvailable) {
          setPristineFolderId(folderId);
          setPristineTagsText(tagsText);
        }
        setPendingHref(promptCollectionItemHref('doc', artifactId, { serverId: account.serverId }));
      } else {
        if (!expectedRevision) throw new Error('prompt_doc_review_unavailable');
        const acceptedRevision = await updatePromptDoc({ artifactId: props.artifactId, expectedRevision,
          title: title.trim(), markdown: latestMarkdown, ...organization,
          serverId: account.serverId, expectedAccountId: account.accountId, executeAction: execute });
        if (accountRef.current !== account) throw new Error('action_account_scope_changed');
        account.assertCurrent();
        revisionRef.current = acceptedRevision;
        setConflict(null);
        if (documentRef.current) documentRef.current = { ...documentRef.current, title: title.trim(), markdown: latestMarkdown };
        acknowledgeTitle(title.trim(), title);
        acknowledgeMarkdown(latestMarkdown);
        if (organizationAvailable) {
          acknowledgeFolderId(folderId);
          acknowledgeTagsText(tagsText);
        }
      }
      return true;
    } catch (error) {
      if (props.artifactId && error && typeof error === 'object' && 'code' in error && error.code === 'version_mismatch') {
        setConflict({ phase: 'detected' });
        return false;
      }
      if (error instanceof ArtifactOrganizationMutationFailureV1 && account && submittedMarkdown !== null) {
        try {
          // A private-row failure cannot erase the content ACK, but a retired
          // editor must not adopt it into another Home or reviewed document.
          if (accountRef.current !== account) throw new Error('action_account_scope_changed');
          account.assertCurrent();
          if (!props.artifactId) {
            acknowledgeTitle(title.trim(), title);
            acknowledgeMarkdown(submittedMarkdown);
            setPendingHref(promptCollectionItemHref('doc', error.details.artifactId, { serverId: account.serverId }));
          } else if (error.details.artifactId === props.artifactId && error.details.contentRevision) {
            revisionRef.current = error.details.contentRevision;
            if (documentRef.current) documentRef.current = { ...documentRef.current, title: title.trim(), markdown: submittedMarkdown };
            acknowledgeTitle(title.trim(), title);
            acknowledgeMarkdown(submittedMarkdown);
          }
        } catch { /* The original captured editor no longer admits this receipt. */ }
      }
      const failure = parseActionExecuteFailure(error);
      if (failure && (accountRef.current !== account || !account?.accountLifetime.isCurrent()
        || failure.errorCode === 'cancelled' || isActionApprovalDeclinedErrorCode(failure.errorCode))) return false;
      Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(failure, t('promptLibrary.saveError')));
      return false;
    } finally {
      setSaving(false);
    }
  }, [acknowledgeFolderId, acknowledgeMarkdown, acknowledgeTagsText, acknowledgeTitle, canEdit, execute, folderField.changed, folderId, isNew, markdown, organizationAvailable, owner, privateOrganization, props.artifactId, saving, setPristineFolderId, setPristineMarkdown, setPristineTagsText, setPristineTitle, tagsField.changed, tagsText, title]);

  const reviewCurrentVersion = React.useCallback(async () => {
    const account = accountRef.current;
    if (!account || !props.artifactId) return;
    try {
      account.assertCurrent();
      const store = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account);
      const current = await readEditorDocument(store, props.artifactId, account.invocationSignal);
      if (accountRef.current !== account) return;
      account.assertCurrent();
      if (!current) throw new Error('prompt_doc_not_found');
      const { artifact, document } = current;
      documentRef.current = { artifact, title: document.title, markdown: document.markdown };
      revisionRef.current = document.revision;
      applyArtifactState(props.artifactId, { preserveDirty: true });
      setConflict({ phase: 'reviewing', title: document.title, markdown: document.markdown });
    } catch {
      Modal.alert(t('common.error'), t('promptLibrary.saveError'));
    }
  }, [applyArtifactState, props.artifactId]);

  const returnToTeam = props.fromTeam ? teamSharedKindPath(props.fromTeam, 'documents') : null;
  const leave = React.useCallback(() => setPendingHref(returnToTeam ?? promptCollectionRoot('doc')), [returnToTeam]);
  const backToTeam = React.useCallback(() => {
    if (!returnToTeam) return;
    if (router.canGoBack()) router.back();
    else router.replace(returnToTeam);
  }, [returnToTeam, router]);
  const discard = React.useCallback(() => {
    applyArtifactState(props.artifactId);
  }, [applyArtifactState, props.artifactId]);
  const { allowSavedNavigation, requestBack } = useUnsavedDraftNavigationGuard({
    navigation,
    isDirty: dirty,
    onDiscard: discard,
    onSave: canSave ? save : undefined,
    onLeave: leave,
    onBack: returnToTeam ? backToTeam : undefined,
    tag: 'PromptDocEditorScreen.leave',
  });
  React.useEffect(() => {
    if (!pendingHref) return;
    setPendingHref(null);
    allowSavedNavigation();
    router.replace(pendingHref as never);
  }, [allowSavedNavigation, pendingHref, router]);

  const savedReview = useSavedDocumentReview({ artifactId: props.artifactId ?? undefined, bodyVersion: savedVersion, scope: editingScope,
    canChange: canEdit && !changed && !saving });
  const menuActions = React.useMemo((): readonly PageHeaderMenuAction[] => {
    if (!props.artifactId) {
      return [{ id: 'discard', testID: 'promptDoc.discard', title: t('common.discard'), onSelect: () => { discard(); leave(); } }];
    }
    const artifactId = props.artifactId;
    return [
      ...(editingScope && canShareArtifact(currentArtifact ?? null) ? [{ id: 'share', testID: 'promptDoc.share', title: t('artifacts.browser.actions.share'), opensChooser: true,
        onSelect: (intent: Parameters<PageHeaderMenuAction['onSelect']>[0]) => {
          const saved = documentRef.current;
          if (saved) shareArtifactFrom(editingScope, { ...saved.artifact, title: saved.title }, intent?.anchor);
        } }] : []),
      ...(editingScope && currentArtifact ? [{ id: 'copyTo', testID: 'promptDoc.copyTo', title: t('artifacts.browser.actions.copyTo'), opensChooser: true,
        onSelect: (intent: Parameters<PageHeaderMenuAction['onSelect']>[0]) => showArtifactCopyDestinationSheet({
          scope: editingScope, copy: (owner, action) => entryActions.duplicate(artifactId, owner, action.execute),
        }, intent?.anchor),
      }] : []),
      { id: 'export', testID: 'promptDoc.export', title: t('promptLibrary.exportMarkdown'), onSelect: () => entryActions.exportDocument(artifactId) },
      ...(deletingAllowed ? [{
        id: 'delete',
        testID: 'promptDoc.delete',
        title: t('common.delete'),
        onSelect: async () => {
          if (await entryActions.remove(artifactId)) {
            discard();
            leave();
          }
        },
      }] : []),
    ];
  }, [currentArtifact, deletingAllowed, discard, editingScope, entryActions, leave, props.artifactId]);

  if (notFound) return <ItemList><ArtifactNotFound testID="promptDoc.notFound" ownPage={false} title={t('artifacts.promptNotFound')} /></ItemList>;

  return (
    <ItemList keyboardShouldPersistTaps="handled">
      <PromptEditorHeader
        testID="promptDoc.header"
        mark="file-text"
        title={title.trim() || (isNew ? t('promptLibrary.newPrompt') : locked ? artifactKindLabel('prompt') : t('promptLibrary.untitledPrompt'))}
        description={t('promptLibrary.surface.docEditorDescription')}
        meta={meta}
        saveTestID="promptDoc.save"
        saveDisabled={!canSave}
        saving={saving}
        onSave={canEdit || currentArtifact === undefined ? () => { void save(); } : undefined}
        onBack={returnToTeam ? requestBack : undefined}
        menuActions={savedReview.menuAction ? [savedReview.menuAction, ...menuActions] : menuActions}
      />

      {loadFailed ? (
        <SurfaceStateCard
          testID="promptDoc.readFailed"
          kind={locked ? 'warning' : 'error'}
          size="page"
          title={locked ? locked.title : t('artifacts.browser.loadFailedTitle')}
          reason={locked ? locked.body : t('artifacts.browser.loadFailedBody')}
          diagnosticCode={loadFailure?.code}
          action={{ label: t('common.retry'), onPress: readAgain }}
        />
      ) : <>
      {conflict ? (
        <View testID="promptDoc.conflict" style={styles.conflict}>
          <SurfaceFreshnessLine
            testID="promptDoc.conflict.line"
            tone="warning"
            reason={t('sessionInstructions.saveConflict')}
            action={conflict.phase === 'detected'
              ? { label: t('sessionInstructions.reviewCurrent'), onPress: () => { void reviewCurrentVersion(); } }
              : undefined}
          />
        </View>
      ) : null}
      {conflict?.phase === 'reviewing' ? (
        <ItemGroup title={t('sessionInstructions.currentVersion')}>
          <SectionContentRow>
            <View testID="promptDoc.conflict.current">
              <Text variant="body" emphasis="medium">{conflict.title}</Text>
              <ToolDiffView oldText={conflict.markdown} newText={markdown} />
            </View>
          </SectionContentRow>
        </ItemGroup>
      ) : null}

      {isNew && editingScope ? (
        <ArtifactCreateOwnerField serverId={editingScope.serverId} owner={owner} onChange={setOwner}
          testID="promptDoc.owner" disabled={saving} />
      ) : null}
      <ItemGroup title={t('promptLibrary.surface.promptSection')} description={t('promptLibrary.surface.promptSectionDescription')}>
        <Item
          title={t('promptLibrary.surface.nameTitle')}
          accessoryLayout="adaptive"
          showChevron={false}
          rightElement={(
            <FieldTextInput
              testID="promptDoc.title"
              value={title}
              onChangeText={setTitle}
              accessibilityLabel={t('promptLibrary.surface.nameTitle')}
              autoCapitalize="sentences"
              autoFocus={isNew}
              editable={canEdit && !isLoading && (!isNew || !saving)}
            />
          )}
        />
        {privateOrganization ? (
          <>
            <Item
              title={t('promptLibrary.folderLabel')}
              detail={findPromptFolderById(promptFoldersV1, folderId)?.name ?? t('promptLibrary.surface.noFolder')}
              testID="promptDoc.folderName"
              onPress={() => { void chooseFolder(); }}
              disabled={!canEdit || isLoading || (isNew && saving) || !organizationAvailable}
            />
            <PromptTagsFieldRow value={tagsText} onChange={setTagsText} testID="promptDoc.tags"
              editable={canEdit && !isLoading && (!isNew || !saving) && organizationAvailable} />
          </>
        ) : null}
      </ItemGroup>

      <ItemGroup title={t('promptLibrary.surface.contentSection')} description={t('promptLibrary.surface.docContentDescription')}>
        <SectionContentRow>
          <View style={styles.editorContainer}>
            <MarkdownCodeEditorField
              resetKey={props.artifactId ?? 'new'}
              testID="promptDoc.editor"
              value={markdown}
              language="markdown"
              onChange={setMarkdown}
              readOnly={!canEdit || isLoading || (isNew && saving)}
              editorRef={editorRef}
              wrapLines={wrapLinesInDiffs !== false}
            />
          </View>
        </SectionContentRow>
      </ItemGroup>
      {savedReview.line}
      </>}
    </ItemList>
  );
});

PromptDocEditorScreen.displayName = 'PromptDocEditorScreen';
