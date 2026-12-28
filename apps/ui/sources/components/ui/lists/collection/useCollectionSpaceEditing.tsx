import * as React from 'react';
import type { View } from 'react-native';
import {
  getDefaultCollectionSpaceIdV1,
  type CollectionEntityKindV1,
  type CollectionSpaceIconV1,
  type CollectionSpaceMutationV1,
  type CollectionSpaceV1,
  type SessionSpaceMembershipV1,
} from '@happier-dev/protocol/collections/spaces/collectionSpacesV1';
import type { CollectionFilterMapV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';
import type { ResourceSpaceMembershipV1 } from '@happier-dev/protocol/collections/spaces/resourceSpaceMembershipV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { isRecord } from '@happier-dev/protocol/common/records';
import { resolveActionExecutionErrorMessage, resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import {
  MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS,
  Popover,
} from '@/components/ui/popover';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { selectCollectionSpace } from '@/sync/domains/session/listing/sessionListSpaces';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { collectionSpaceSettingRefs } from '@/components/settings/session/collectionSpaceSettings';
import { COLLECTION_SPACE_KIND_PRESENTATION } from '@/components/settings/session/collectionSpaceKindPresentation';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { t, type TranslationKeyNoParams } from '@/text';

import {
  CollectionSpaceForm,
  type CollectionSpaceFormValue,
} from './CollectionSpaceForm';
import { collectionSpaceIconKey, unwornCollectionSpaceIcon } from './collectionSpaceGlyphs';

const FORM_POPOVER_WIDTH_PX = 340;
const NO_SUMMARY: readonly string[] = [];

/** The membership a create and an edit carry, per list kind: Session and Review spaces have one. */
type SpaceMembershipFor = {
  [P in CollectionEntityKindV1]: (mode: SessionSpaceMembershipV1['mode'] | undefined) => Readonly<{
    create: CollectionSpaceV1<P>['membership'];
    edit: (P extends 'sessionWork' ? Pick<SessionSpaceMembershipV1, 'mode'> : P extends 'review' ? ResourceSpaceMembershipV1 : never) | undefined;
  }>;
};
const NO_MEMBERSHIP = { create: undefined, edit: undefined } as const;
const SPACE_MEMBERSHIP_FOR: SpaceMembershipFor = {
  sessionWork: (mode) => (mode ? { create: { mode, tags: [] }, edit: { mode } } : NO_MEMBERSHIP),
  workflow: () => NO_MEMBERSHIP,
  workflowRun: () => NO_MEMBERSHIP,
  discussion: () => NO_MEMBERSHIP,
  deploymentEnvironment: () => NO_MEMBERSHIP,
  // A Review space's manual members are Account-scoped associations (P02), not tags on its definition.
  review: (mode) => (mode ? { create: { mode }, edit: { mode } } : NO_MEMBERSHIP),
};

type CollectionSpaceKindMembershipKeys = Readonly<{ smart: TranslationKeyNoParams; manual: TranslationKeyNoParams }>;

type SpaceForm = Readonly<{
  error: Readonly<{ message: string; retrySave: boolean }> | null;
  busy: boolean;
}> & (
  | Readonly<{ mode: 'create' }>
  | Readonly<{ mode: 'edit'; spaceId: string; initial: CollectionSpaceFormValue }>
);

/**
 * One owner for a saved-space list's space writes (lab `clfilter:save`), whatever it lists: the
 * `settings.invoke` `<entity>.list.spaces` intent (create, edit, delete, reset, reorder), the selected-space
 * device-local selection, and the save/edit form hanging from the list's header. Sessions, Workflows and Discussions bind
 * it with their own filter and summary; nothing here knows what a filter means.
 */
export function useCollectionSpaceEditing<K extends CollectionEntityKindV1>(
  input: Readonly<{
    entityKind: K;
    testIDPrefix: string;
    scope: AccountSettingsScope | null;
    spaces: readonly CollectionSpaceV1<K>[];
    selectedSpace: CollectionSpaceV1<K> | null;
    /** The stored shape of what the list shows now (the space plus its transient conditions). */
    currentFilter: CollectionFilterMapV1[K];
    /** A new space's prefill, from the conditions on screen. */
    suggestion: Readonly<{ name: string; icon: CollectionSpaceIconV1 }>;
    /** What creating a space from this list will keep. */
    summary: readonly string[];
    /** Phrases the conditions of the saved space being edited, when the caller can describe them. */
    summarizeSavedFilter?: (filter: CollectionFilterMapV1[K]) => readonly string[];
    /** Whether the list offers "Include needs-you from everywhere" (Sessions). */
    everywhereChoice?: boolean;
    anchorRef: React.RefObject<View | null>;
    /** Called before the form opens (the condition editor closes, so one surface hangs at a time). */
    onWillOpenForm?: () => void;
  }>,
) {
  const { entityKind, selectedSpace, currentFilter, spaces } = input;
  // Session and Review spaces carry manual membership; TypeScript cannot narrow a generic K.
  const membershipKind = entityKind === 'sessionWork' || entityKind === 'review';
  const refs = React.useMemo(
    () => collectionSpaceSettingRefs(entityKind),
    [entityKind],
  );
  const defaultSpaceId = getDefaultCollectionSpaceIdV1(entityKind);
  const serverId = input.scope?.serverId;
  const accountId = input.scope?.accountId;
  // The executor's result object is new every render; only its `execute` keeps an identity per binding.
  const { execute } = useMountedActionExecution(serverId ?? null);
  const [form, setForm] = React.useState<SpaceForm | null>(null);
  const editTarget = form?.mode === 'edit' ? spaces.find(space => space.id === form.spaceId) : undefined;
  if (form?.mode === 'edit' && !editTarget) setForm(null);
  const savedFilter = editTarget?.filter;
  const summarizeSavedFilter = input.summarizeSavedFilter;
  const editSummary = React.useMemo(() => savedFilter === undefined
    ? NO_SUMMARY : summarizeSavedFilter?.(savedFilter) ?? NO_SUMMARY, [savedFilter, summarizeSavedFilter]);

  const write = React.useCallback(
    async (mutation: CollectionSpaceMutationV1<K>, operation?: UiActionOperation): Promise<string | null> => {
      const fallback = t(mutation.op === 'delete' || mutation.op === 'resetDefault'
        ? 'errors.operationFailed' : 'sessionsList.spacesSaveFailed');
      try {
        const result = await execute('settings.invoke', {
          anchor: refs.spaces.anchor,
          input: { kind: 'collection_space', entityKind, mutation },
        }, operation);
        if (!result.ok) return resolveActionExecutionFailureMessage(result, fallback) ?? fallback;
        const outcome = isRecord(result.result) ? result.result : null;
        if (outcome?.status === 'completed') return null;
        return resolveActionExecutionErrorMessage({ code: outcome?.reason }, fallback, { closedCodesOnly: true });
      } catch (error) {
        return resolveActionExecutionErrorMessage(error, fallback);
      }
    },
    [execute, entityKind, refs.spaces.anchor],
  );
  const invoke = React.useCallback(
    async (mutation: CollectionSpaceMutationV1<K>, operation?: UiActionOperation) => (await write(mutation, operation)) === null,
    [write],
  );

  const selectSpace = React.useCallback(
    (spaceId: string): boolean => {
      if (!serverId || !accountId) return false;
      selectCollectionSpace({ serverId, accountId }, entityKind, spaceId);
      return true;
    },
    [serverId, accountId, entityKind],
  );

  const onWillOpenForm = input.onWillOpenForm;
  const openSaveAs = React.useCallback(() => {
    onWillOpenForm?.();
    setForm({ mode: 'create', error: null, busy: false });
  }, [onWillOpenForm]);
  const openEdit = React.useCallback((spaceId = selectedSpace?.id) => {
    const space = selectedSpace?.id === spaceId ? selectedSpace : spaces.find(item => item.id === spaceId);
    if (!space) return;
    const membership = membershipKind ? (space as CollectionSpaceV1<'sessionWork' | 'review'>).membership : undefined;
    onWillOpenForm?.();
    setForm({
      mode: 'edit', spaceId: space.id, error: null, busy: false,
      initial: {
        name: space.name,
        icon: space.icon,
        includeNeedsYouEverywhere: space.includeNeedsYouEverywhere,
        ...(membershipKind ? { membershipMode: membership?.mode ?? 'filter_or_manual' } : {}),
      },
    });
  }, [membershipKind, onWillOpenForm, selectedSpace, spaces]);
  const closeForm = React.useCallback(() => setForm(null), []);
  const saveChanges = React.useCallback(async () => {
    if (!selectedSpace) return;
    const refusal = await write({
      op: 'edit',
      spaceId: selectedSpace.id,
      changes: { filter: currentFilter },
    });
    if (refusal !== null) Modal.alert(t('errors.operationFailed'), refusal);
  }, [currentFilter, write, selectedSpace]);
  const submitForm = React.useCallback(
    async (value: CollectionSpaceFormValue) => {
      if (!form || (form.mode === 'edit' && !editTarget)) return;
      const { membershipMode, ...fields } = value;
      const membershipFor: SpaceMembershipFor[K] = SPACE_MEMBERSHIP_FOR[entityKind];
      const membership = membershipFor(membershipMode);
      let mutation: CollectionSpaceMutationV1<K>;
      if (form.mode === 'create') {
        mutation = {
          op: 'create',
          space: {
            entityKind, id: randomUUID(), ...fields,
            ...(membership.create ? { membership: membership.create } : {}),
            filter: currentFilter,
          },
        };
      } else {
        const { initial } = form;
        // Conditions are edited separately through Save changes. A list projection can
        // contain a peer's filter or a local fallback for an unavailable Home.
        const changes = {
          ...(fields.name !== initial.name.trim() ? { name: fields.name } : {}),
          ...(collectionSpaceIconKey(fields.icon) !== collectionSpaceIconKey(initial.icon) ? { icon: fields.icon } : {}),
          ...(fields.includeNeedsYouEverywhere !== initial.includeNeedsYouEverywhere
            ? { includeNeedsYouEverywhere: fields.includeNeedsYouEverywhere } : {}),
          ...(membershipMode !== initial.membershipMode && membership.edit ? { membership: membership.edit } : {}),
        };
        if (Object.keys(changes).length === 0) {
          setForm(null);
          return;
        }
        mutation = { op: 'edit', spaceId: form.spaceId, changes };
      }
      const pending = { ...form, busy: true, error: null };
      setForm(pending);
      const refusal = await write(mutation);
      setForm((current) =>
        current !== pending
          ? current
          : refusal === null
            ? null
            : {
                ...current,
                busy: false,
                error: { message: refusal, retrySave: true },
              },
      );
    },
    [currentFilter, editTarget, entityKind, form, write],
  );
  const deleteTarget = React.useCallback(async () => {
    if (!editTarget) return;
    const reset = editTarget.id === defaultSpaceId;
    if (!reset) {
      // Removing a definition keeps one confirmation; the sessions it held stay where they are.
      const confirmed = await Modal.confirm(
        t('sessionsList.spacesDeleteTitle', { name: editTarget.name }),
        t('sessionsList.spacesDeleteBody'),
        { confirmText: t('sessionsList.spacesDelete'), destructive: true },
      );
      if (!confirmed) return;
    }
    const refusal = reset
      ? await write({ op: 'resetDefault' })
      : await write({ op: 'delete', spaceId: editTarget.id }, { confirmed: true });
    setForm(current => {
      if (current === null || current !== form) return current;
      return refusal === null ? null : { ...current, error: { message: refusal, retrySave: false } };
    });
  }, [defaultSpaceId, editTarget, form, write]);
  /** Moves a space before another (null: to the end); the strip, menu, swipes and digits follow the order. */
  const reorder = React.useCallback(
    (spaceId: string, beforeSpaceId: string | null) =>
      invoke({ op: 'reorder', spaceId, beforeSpaceId }),
    [invoke],
  );

  // A new space never repeats a glyph its list already wears, from Save as space or Settings' New alike.
  const suggestedIcon = React.useMemo(
    () => unwornCollectionSpaceIcon(input.suggestion.icon, input.spaces),
    [input.spaces, input.suggestion.icon],
  );
  const presentation = COLLECTION_SPACE_KIND_PRESENTATION[entityKind];
  const membershipKeys: CollectionSpaceKindMembershipKeys | undefined =
    'membershipKeys' in presentation ? presentation.membershipKeys : undefined;
  const formNode =
    form === null || (form.mode === 'edit' && !editTarget) ? null : (
      <CollectionSpaceForm
        key={form.mode === 'edit' ? `edit:${form.spaceId}` : 'create'}
        testIDPrefix={input.testIDPrefix}
        mode={form.mode}
        everywhereChoice={input.everywhereChoice}
        initial={
          form.mode === 'edit'
            ? form.initial
            : { ...input.suggestion, icon: suggestedIcon, includeNeedsYouEverywhere: false,
                ...(membershipKind ? { membershipMode: 'filter_or_manual' as const } : {}) }
        }
        suggestedIcons={[suggestedIcon]}
        summary={form.mode === 'edit' ? editSummary : input.summary}
        {...(membershipKeys ? { membershipDescriptions: {
          smart: t(membershipKeys.smart), manual: t(membershipKeys.manual) } } : {})}
        busy={form.busy}
        error={form.error?.message}
        retrySave={form.error?.retrySave}
        // Definitions live in an Account's settings: without one there is nowhere to save (P6 §7.2).
        disabledReason={serverId && accountId ? null : t('sessionsList.spacesNeedsAccount')}
        deletion={
          form.mode === 'edit'
            ? form.spaceId === defaultSpaceId
              ? 'reset'
              : 'delete'
            : undefined
        }
        onSubmit={(value) => {
          void submitForm(value);
        }}
        onCancel={closeForm}
        onDelete={() => {
          void deleteTarget();
        }}
      />
    );
  const formMode = form?.mode;
  const anchorRef = input.anchorRef;
  const formOverlay = React.useMemo(
    () => (
      <Popover
        open={formMode !== undefined}
        anchorRef={anchorRef}
        placement="bottom"
        gap={6}
        boundaryRef={null}
        edgePadding={{ horizontal: 8, vertical: 8 }}
        maxWidthCap={FORM_POPOVER_WIDTH_PX}
        autoFocusOnOpen
        portal={MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS}
        onRequestClose={closeForm}
        backdrop={false}
        phonePresentation="sheet"
        // Also the phone sheet's title: a name, not the menu item that opened it ("Save as space…").
        accessibilityLabel={
          formMode === 'edit' && editTarget
            ? t('sessionsList.spacesEditNamed', { name: editTarget.name })
            : t('sessionsList.spacesNew')
        }
        containerStyle={{ paddingHorizontal: 0 }}
      >
        {({ maxHeight }) => (
          <FloatingOverlay
            maxHeight={maxHeight}
            surfaceChrome="theme"
            scrollEnabled={false}
          >
            {formNode}
          </FloatingOverlay>
        )}
      </Popover>
    ),
    [anchorRef, closeForm, editTarget, formMode, formNode],
  );

  return {
    invoke,
    selectSpace,
    reorder,
    openSaveAs,
    openEdit,
    saveChanges,
    formOverlay,
  };
}
