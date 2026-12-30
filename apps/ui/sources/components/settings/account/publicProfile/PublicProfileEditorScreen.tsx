import { useWindowWidthAtLeast } from '@/utils/platform/useViewportClass';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PUBLIC_PROFILE_HERO_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import type {
  HappierPublicProfileHeroGeometry,
} from '@happier-dev/plugin-ui/presentation';
import {
  PUBLIC_PROFILE_FIELDS_V1,
  type PublicProfileField,
  type PublicProfilePolicyV1,
} from '@happier-dev/protocol/account/publicProfile';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { createPublicProfileProjector, projectPublicProfileIdentity, projectPublicProfilePreview } from '@happier-dev/protocol/account/projectPublicProfile';
import { PublicProfilePreviewResultV1Schema, type PublicProfilePreparationUnavailableReasonV1,
  type PublicProfileUpdateIntentV1 } from '@happier-dev/protocol/account/publicProfileIntents';
import type {
  PublicProfileAppearanceV1,
  PublicProfileContextV1,
  PublicProfileLocalPreviewViewV1,
  PublicProfileOwnerRecordV1,
  PublicProfilePreparedAppearanceV1,
} from '@happier-dev/protocol/account/publicProfilePublication';
import type { PublicProfilePreviewAdmission } from '@happier-dev/protocol/actions/executor/publicProfileActions';
import type { BuiltinUsagePublicPresentationV1 } from '@happier-dev/protocol/widgets';

import { AtmospherePreview, PublicPictureBand } from '@/components/atmosphere/look/AtmospherePreview';
import { pictureCreditLine } from '@/components/atmosphere/look/pictureCredit';
import { usePublicProfileAtmospherePreviewValue } from '@/sync/store/settingsPreview';
import { useAtmospherePictureCatalog } from '@/components/atmosphere/useAtmospherePictureCatalog';
import { LookPopover } from '@/components/atmosphere/look/LookChip';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import {
  formatUsageCalendarPeriod,
} from '@/sync/domains/usage/usageCalendarPresentation';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t } from '@/text';
import { useAccountEncryptionMode } from '../useAccountEncryptionMode';
import {
  PublicProfileEditor,
  type PublicProfileEditorView,
} from './PublicProfileEditor';
import {
  PublicProfileLookPanel,
  usePreparePublicProfileLook,
} from './PublicProfileLookPanel';
import { PublicProfileConsentStatus } from './PublicProfileConsentStatus';
import { PublicProfileDetailsPanel } from './PublicProfileDetailsPanel';
import { PublicProfileHiddenBlockNote } from './PublicProfileHiddenBlockNote';
import { publicProfileFigureControls } from './PublicProfileFigureEye';
import { PublicProfilePublicData } from './PublicProfilePublicData';
import { PublicProfileReview } from './PublicProfileReview';
import { prepareAppliedProfileAppearance, preparedPictureCopy, useAppliedPictureCopy } from './publicPictureCopy';
import {
  createPublicProfileDraft,
  draftLookPresentation,
  draftPreviewMetadata,
  draftVisitorTheme,
  publicProfileDraftQuery,
  publicProfileRecordPeriod,
  setPublicProfileDraftTheme,
  resolvePublicFieldPlacements,
  resolvePublicProfileDraftChanges,
  reconcilePublicProfileDraft,
  shareablePublicProfileDraftMetadata,
  type PublicProfileDraft,
  type PublicProfilePeriod,
} from './publicProfileDraft';
import { reportPublicProfileMutationFailure, settlePublicProfileMutation } from './publicProfileMutation';
import { usePublicProfileOwnerRead } from './usePublicProfileOwnerRead';
import { usePublicProfileStorePublishedHost } from './publicProfileStorePublished';
import { usePublicProfileWidgetArea } from './usePublicProfileWidgetArea';
import { PublicProfileWidgetArea, publicProfilePresetNames, usePublicProfileUsageContext } from './PublicProfileWidgetArea';
import { usePublicProfileConsent } from './usePublicProfileConsent';
import { publicProfileLinkLabel, publicProfilePageLabels, usePublicProfileUsageHost } from './publicProfilePresentation';
import { openUsageRecapComposer } from '@/components/settings/usage/widgets/recap/UsageRecapComposer';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { PublishRiseBand } from './publicProfilePublishRise';
import { PublicProfileWidgetPreviewProvider, type PublicProfileWidgetPreview } from './PublicProfileWidgetSurface';

/** The owner's own values for every item: computed locally, never uploaded or published. */
const OWNER_POLICY: PublicProfilePolicyV1 = {
  indexable: false,
  fields: Object.fromEntries(
    PUBLIC_PROFILE_FIELDS_V1.map((field) => [field, true]),
  ) as PublicProfilePolicyV1['fields'],
};
const BLOCK_TITLE_KEYS = {
  usage_period_summary: 'totals',
  usage_parallel: 'parallel',
  usage_rhythm: 'sky',
  usage_breakdowns: 'crew',
  usage_planet: 'planet',
  usage_orbit: 'orbit',
  usage_outcomes: 'shipped',
} as const;

function blockTitle(
  presentation: BuiltinUsagePublicPresentationV1,
): string | undefined {
  if (presentation.widgetId === 'usage_flow') return t('usage.board.charts.inputRiver');
  if (presentation.widgetId === 'usage_run_length' && presentation.inputs.style === 'runLength') {
    return t('publicIdentity.publicData.fields.sessionDurations');
  }
  // Rhythm's hour forms are their own blocks: Night owl's "When agents work" and "Week tide".
  const key = presentation.widgetId === 'usage_rhythm' && presentation.inputs.style === 'weekdayHour' ? 'hours'
    : presentation.widgetId === 'usage_rhythm' && presentation.inputs.style === 'weekTide' ? 'tide'
      : BLOCK_TITLE_KEYS[presentation.widgetId as keyof typeof BLOCK_TITLE_KEYS];
  return key ? t(`publicIdentity.blocks.${key}`) : undefined;
}

function blockIds(view: PublicProfileEditorView | null): ReadonlySet<string> {
  return new Set(
    view?.layout.items.flatMap((item) =>
      item.kind === 'widget'
        ? [item.id]
        : item.children.map((child) => child.id),
    ) ?? [],
  );
}

/**
 * What the preview needs to compile the page. The band is drawn locally from the draft, so a picture
 * is prepared only at review time; the preview itself never carries pixels.
 */
function previewAppearance(
  draft: PublicProfileDraft,
  applied: PublicProfilePreparedAppearanceV1 | null,
): PublicProfilePreparedAppearanceV1 {
  if (draft.appearance.kind === 'applied') {
    const base = applied ?? { atmosphere: { source: 'none' }, theme: 'auto' };
    return draft.appearance.theme ? { ...base, theme: draft.appearance.theme } : base;
  }
  const atmosphere = draft.appearance.atmosphere;
  return {
    theme: draft.appearance.theme,
    atmosphere:
      atmosphere.source === 'planet'
        ? { source: 'planet', planet: atmosphere.planet }
        : { source: 'none' },
  };
}

/**
 * Settings → Account → Public profile → Edit: the owner's page with Edit and Preview, Public data,
 * Look, a reviewed first Publish and direct Apply. Published consent has its own acknowledged update.
 */
export function PublicProfileEditorScreen(): React.ReactElement {
  const scope = useAccountSettingsScope();
  return <CapturedPublicProfileEditorScreen key={JSON.stringify(scope)} scope={scope} />;
}

/** Private snapshot, consent and Look memory belong to the captured publishing Account. */
function CapturedPublicProfileEditorScreen({ scope }: Readonly<{ scope: ReturnType<typeof useAccountSettingsScope> }>): React.ReactElement {
  const RecapCommandBridge = useCurrentUiContextCommandBridge();
  const router = useRouter();
  const execution = useMountedActionExecution(scope);
  const serverId = scope?.serverId ?? '';
  const { state, reload, acknowledge } = usePublicProfileOwnerRead(execution, scope);
  const read = state.kind === 'ready' ? state.read : null;
  const record = read?.kind === 'ready' ? read.record : null;
  const context = read?.context ?? null;
  const storePublished = usePublicProfileStorePublishedHost(read?.storePublished);
  const encryption = useAccountEncryptionMode();
  const singleColumn = !useWindowWidthAtLeast(HAPPIER_PUBLIC_PROFILE_HERO_METRICS.singleColumnBelowWidthPx);
  const [draftState, setDraftState] = React.useState<{
    record: PublicProfileOwnerRecordV1 | null; draft: PublicProfileDraft | null;
  }>({ record: null, draft: null });
  const privateDraft = draftState.draft;
  const setDraft = React.useCallback<React.Dispatch<React.SetStateAction<PublicProfileDraft | null>>>(update => {
    setDraftState(current => {
      const draft = typeof update === 'function' ? update(current.draft) : update;
      return draft === current.draft ? current : { ...current, draft };
    });
  }, []);
  if (read && (!privateDraft || draftState.record !== record)) {
    setDraftState({ record, draft: reconcilePublicProfileDraft(privateDraft, draftState.record, record) });
  }
  const acknowledgeDraft = React.useCallback((next: PublicProfileOwnerRecordV1 | null, submitted?: PublicProfileDraft) => {
    setDraftState(current => ({
      record: next, draft: reconcilePublicProfileDraft(current.draft, current.record, next, submitted),
    }));
    acknowledge(next);
  }, [acknowledge]);
  // Placed widgets read the page's own public period, as visitors' numbers do.
  const areaPeriod = privateDraft?.period ?? createPublicProfileDraft(record, { layout: { v: 1, items: [] } }).period;
  const areaUsage = usePublicProfileUsageContext(areaPeriod);
  const presetNames = React.useMemo(publicProfilePresetNames, []);
  const widgetArea = usePublicProfileWidgetArea(serverId, execution, blockTitle, areaUsage.context, presetNames);
  const draft = React.useMemo(() => privateDraft && widgetArea.candidate
    ? { ...privateDraft, layout: widgetArea.candidate.layout } : privateDraft, [privateDraft, widgetArea.candidate?.layout]);
  const [mode, setMode] = React.useState<'edit' | 'preview'>('edit');
  // The local preview and the period it was prepared for, so the title never names a period its numbers don't cover.
  const [snapshotView, setSnapshotView] =
    React.useState<Readonly<{ view: PublicProfileLocalPreviewViewV1; period: PublicProfilePeriod }> | null>(null);
  // The outcome line: a failure or uncertainty is a warning; a completed Publish, Apply or Undo is a success.
  // A first Publish ends on its result: the page's link, with Copy link and Badge (lab ppflow-F2ok).
  const [noticeState, setNoticeState] = React.useState<Readonly<{ text: string; tone: 'success' | 'warning'; link?: string; copied?: boolean }> | null>(null);
  const setNotice = React.useCallback((text: string | null, tone: 'success' | 'warning' = 'warning') =>
    setNoticeState(text ? { text, tone } : null), []);
  const visibleNotice = widgetArea.compilationFailed
    ? { text: t('publicIdentity.profile.reasons.preparation_unavailable'), tone: 'warning' as const, link: undefined, copied: undefined }
    : noticeState;
  const [publishMoment, setPublishMoment] = React.useState<number | null>(null);
  // The moment lives until its result line has entered; then Edit/Preview remounts show the settled page.
  const settlePublishMoment = React.useCallback(() => setPublishMoment(null), []);
  // Why the page's own Usage preview is missing: said once, on the page's period line.
  const [previewReason, setPreviewReason] = React.useState<PublicProfilePreparationUnavailableReasonV1 | null>(null);
  const [omittedPrivateProjectCount, setOmittedPrivateProjectCount] = React.useState(0);
  const [submitting, setSubmitting] = React.useState(false);
  const [panel, setPanel] = React.useState<'look' | 'publicData' | 'details' | null>(null);
  const lookAnchor = React.useRef<View>(null);
  const dataAnchor = React.useRef<View>(null);
  const detailsAnchor = React.useRef<View>(null);
  const [undoable, setUndoable] = React.useState<{
    inverse: PublicProfileUpdateIntentV1;
    acknowledged: PublicProfileOwnerRecordV1;
  } | null>(null);
  if (undoable && !isPublicProfileUndoCurrent(undoable, record)) {
    setUndoable(null);
  }
  React.useEffect(() => {
    if (record?.state === 'published') return;
    // A local result belongs to the live publication, including when another Session withdraws it.
    setNoticeState(current => current?.tone === 'warning' ? current : null);
    setPublishMoment(null);
    setUndoable(null);
  }, [record?.state]);
  const prepareLook = usePreparePublicProfileLook(serverId);
  const consent = usePublicProfileConsent({ record, draft, setDraft, execution, onAcknowledged: acknowledge, reload });

  const query = publicProfileDraftQuery({ period: areaPeriod });
  const previewMetadata = React.useMemo(() => draft ? draftPreviewMetadata(draft, record) : {}, [draft?.metadata, record]);
  // The private draft owns its reviewed Look even after withdrawal deletes the public edition.
  const recordAppearance = draft?.appearance.kind === 'applied' ? draft.appearance.value : record?.appearance ?? null;
  const appliedPicture = recordAppearance?.atmosphere.source === 'picture' ? recordAppearance.atmosphere.picture : null;
  const appliedPictureData = useAppliedPictureCopy(
    appliedPicture && context?.urls?.page ? `${context.urls.page}/background` : null,
    appliedPicture?.ref.id ?? null,
  );
  const appliedAppearance = React.useMemo<PublicProfilePreparedAppearanceV1 | null>(() => {
    return prepareAppliedProfileAppearance(recordAppearance, appliedPictureData);
  }, [recordAppearance, appliedPictureData]);

  // One local preview with every item gives the owner's own values; visitors are projected from it.
  // The snapshot depends only on the period; blocks, consent and look are compiled locally from it,
  // so editing the page never re-reads Usage. The latest callbacks are read without restarting.
  const latest = React.useRef({ executeValue: execution.executeValue, draft, appliedAppearance });
  latest.current = { executeValue: execution.executeValue, draft, appliedAppearance };
  const { ready } = execution;
  const queryKey = JSON.stringify(query);
  const hasDraft = draft !== null;
  const [attempt, setAttempt] = React.useState(0);
  const previewAdmission = React.useRef<Readonly<{ queryKey: string; pending: Promise<PublicProfilePreviewAdmission | null> }> | null>(null);
  React.useEffect(() => {
    const { draft: seed } = latest.current;
    if (!ready || !hasDraft || !seed) return;
    let current = true;
    setPreviewReason(null);
    const pending = (async () => {
      let admitted: PublicProfilePreviewAdmission | null = null;
      try {
        const result = PublicProfilePreviewResultV1Schema.parse(
          await latest.current.executeValue('account.public_profile.preview', {
            policy: OWNER_POLICY,
            metadataSelection: {},
            query: JSON.parse(queryKey),
            // Facts are independent of placement; composing the private area never re-queries Usage.
            layout: { v: 1, items: [] },
            appearance: previewAppearance(seed, latest.current.appliedAppearance),
          }, { capturePublicProfilePreview: preview => { if (current) admitted = preview; } }),
        );
        if (!current) return null;
        if (result.kind === 'ready') {
          setSnapshotView({ view: result.view, period: JSON.parse(queryKey).period.relative });
          setOmittedPrivateProjectCount(result.omittedPrivateProjectCount ?? 0);
        }
        else setPreviewReason(result.reason);
        return admitted;
      } catch {
        if (current) setPreviewReason('preparation_unavailable');
        return null;
      }
    })();
    previewAdmission.current = { queryKey, pending };
    return () => {
      current = false;
      previewAdmission.current = null;
    };
  }, [ready, queryKey, hasDraft, attempt]);

  // Revocation never requires unlocked/fresh Usage: the acknowledged public snapshot is sufficient.
  const previewSnapshot = snapshotView?.view.snapshot ?? record?.snapshot ?? null;
  const previewPeriod = snapshotView?.period ?? publicProfileRecordPeriod(record);
  const projector = React.useMemo(() => previewSnapshot ? createPublicProfileProjector(previewSnapshot) : null, [previewSnapshot]);
  const ownerProjection = React.useMemo(() => context && projector ? projector.project({ context, metadata: previewMetadata, policy: OWNER_POLICY,
    relativePeriod: previewPeriod }) : null, [projector, context, previewMetadata, previewPeriod]);
  const visitorProjection = React.useMemo(() => context && projector && draft ? projector.project({ context, metadata: previewMetadata, policy: draft.policy,
    relativePeriod: previewPeriod }) : null, [projector, context, previewMetadata, draft?.policy, previewPeriod]);
  const views = React.useMemo(() => {
    if (!ownerProjection || !visitorProjection || !draft || !context || !previewSnapshot) return null;
    const owner = { ...ownerProjection.view, layout: ownerProjection.projectLayout(draft.layout) };
    const visitor = { ...visitorProjection.view, layout: visitorProjection.projectLayout(draft.layout) };
    const visible = blockIds(visitor);
    return {
      owner,
      visitor,
      hidden: new Set([...blockIds(owner)].filter((id) => !visible.has(id))),
      placements: resolvePublicFieldPlacements({
        context,
        snapshot: previewSnapshot,
        draft,
      }),
    };
  }, [ownerProjection, visitorProjection, draft?.layout, draft?.policy, context, previewSnapshot]);

  const changes = draft
    ? resolvePublicProfileDraftChanges(record, draft)
    : null;
  const changeCount = changes
    ? Number(changes.policy) +
      Number(changes.layout) +
      Number(changes.appearance) +
      Number(changes.metadata) +
      Number(changes.period)
    : 0;
  const usage = usePublicProfileUsageHost(serverId, previewSnapshot ?? null);
  const pictures = useAtmospherePictureCatalog();
  const lookPresentation = draft ? draftLookPresentation(draft) : null;
  const pictureRef = lookPresentation?.source === 'picture' ? lookPresentation.picture.ref : null;
  const creditPicture = pictureRef?.kind === 'builtin' ? pictures.find(picture => picture.id === pictureRef.id) : undefined;
  const credit = creditPicture ? pictureCreditLine(creditPicture) : null;
  const nothingToShow = !previewSnapshot && previewReason !== null;
  const awaitingReason = previewReason ? t(`publicIdentity.profile.reasons.${previewReason}`) : t('publicIdentity.editor.preparing');
  // While preparing, the period line says so; a known reason is said by the unavailable line with its Retry instead.
  const pendingLine = previewReason ? undefined : t('publicIdentity.editor.preparing');
  // Preview says about the owner only what visitors read; Edit keeps the owner's own values.
  const identityProjection = mode === 'preview' ? visitorProjection : ownerProjection;
  const identityPolicy = mode === 'preview' ? draft?.policy : OWNER_POLICY;
  const displayContext = React.useMemo(() => context && identityPolicy ? {
    ...context, identity: identityProjection?.view.identity ?? projectPublicProfileIdentity(context.identity, identityPolicy, previewMetadata.avatar),
  } : null, [context, identityPolicy, identityProjection, previewMetadata.avatar]);
  const labels = React.useMemo(() => displayContext ? publicProfilePageLabels(
    displayContext, previewSnapshot, credit, previewPeriod, pendingLine) : null, [displayContext, previewSnapshot, credit, previewPeriod, pendingLine]);
  // Until the page has its own preview, it is still this person's page: their name, handle and band.
  const shellView = React.useMemo(() => displayContext?.handle ? {
    v: 1 as const, handle: displayContext.handle, indexable: false, state: 'published' as const, identity: displayContext.identity,
    metadata: {}, snapshot: null, layout: { v: 1 as const, items: [] }, urls: displayContext.urls,
  } : null, [displayContext]);
  // Read at press time, so the page's preview keeps its identity while consent state changes.
  const consentLatest = React.useRef(consent);
  consentLatest.current = consent;
  const shareField = React.useCallback((field: PublicProfileField) => { void consentLatest.current.updateField(field, true); }, []);
  const hiddenBlockIds = views?.hidden;
  // Edit draws every block with the owner's values; one visitors don't see stays in place, quieted,
  // with the one item it needs and its Share, exactly as the page draws it for its owner (lab ppcomp-E).
  const consentPending = consent.state.kind === 'pending';
  const policy = draft?.policy;
  const toggleField = React.useCallback((field: PublicProfileField, shown: boolean) => {
    void consentLatest.current.updateField(field, shown);
  }, []);
  const figureControls = React.useMemo(() => policy
    ? publicProfileFigureControls({ policy, disabled: consentPending, onToggle: toggleField }) : null, [policy, consentPending, toggleField]);
  const owner = React.useMemo(() => hiddenBlockIds && draft && context && previewSnapshot ? {
    hiddenBlockIds, onlyYou: t('publicIdentity.editor.onlyYou'), ...figureControls,
    renderHiddenNote: (blockId: string) => <PublicProfileHiddenBlockNote blockId={blockId} layout={draft.layout} context={context}
      snapshot={previewSnapshot} policy={draft.policy} projector={projector ?? undefined} disabled={consent.state.kind === 'pending'}
      onShare={shareField} />,
  } : undefined, [hiddenBlockIds, draft, context, previewSnapshot, consent.state.kind, shareField, projector, figureControls]);
  const widgetPreview = React.useMemo<PublicProfileWidgetPreview | null>(() => !(context && draft && labels) ? null
    : !previewSnapshot ? { kind: 'unavailable', reason: awaitingReason } : {
    kind: 'ready',
    source: { context, policy: mode === 'edit' ? OWNER_POLICY : draft.policy, metadata: previewMetadata, snapshot: previewSnapshot,
      appearance: previewAppearance(draft, appliedAppearance) },
    projection: (mode === 'edit' ? ownerProjection : visitorProjection) ?? undefined,
    labels, usage, ...(mode === 'edit' && owner ? { owner } : {}), ...(storePublished ? { storePublished } : {}),
  }, [context, previewSnapshot, draft, labels, mode, appliedAppearance, usage, awaitingReason, previewMetadata, owner, ownerProjection,
    visitorProjection, storePublished]);

  const { prepareLayout } = widgetArea;
  const submit = React.useCallback(async () => {
    if (!draft || !context?.service) return;
    const publishing = !record || record.state === 'draft';
    if (publishing && draft.appearance.kind === 'applied' && !appliedAppearance) {
      setNotice(t('publicIdentity.profile.reasons.asset_unavailable'));
      return;
    }
    let appearance: PublicProfilePreparedAppearanceV1 | undefined;
    const recover = async () => {
      const refreshed = await reload();
      const observed = refreshed?.kind === 'ready' ? refreshed.record.appearance : null;
      // Home assigns a new reference to each uploaded picture, so the read can only confirm planet or None.
      if (publishing || !appearance || appearance.atmosphere.source === 'picture'
        || !observed || !sameStrictJsonValue(appearance, observed)) return;
      setDraft(current => current?.appearance === draft.appearance
        ? { ...current, appearance: { kind: 'applied', value: observed } } : current);
    };
    const review = (disclosure: PublicProfileLocalPreviewViewV1 | null,
      policy: PublicProfilePolicyV1, prepared: PublicProfilePreparedAppearanceV1,
      period: string, reviewContext: PublicProfileContextV1 = context, omittedCount = 0): Promise<boolean> => {
      const service = reviewContext.service;
      if (!service) return Promise.resolve(false);
      const picture = prepared.atmosphere.source === 'picture' ? prepared.atmosphere.picture : null;
      const pictureCopy = picture ? preparedPictureCopy(picture) : null;
      const signal = execution.getSignal();
      return new Promise(resolve => {
        let settled = false;
        let modalId: string;
        const finish = (confirmed: boolean) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', abort);
          resolve(confirmed && !signal.aborted);
        };
        const abort = () => { finish(false); Modal.hide(modalId); };
        if (signal.aborted) { resolve(false); return; }
        modalId = Modal.show({
          component: PublicProfileReviewModal,
          props: {
            pageUrl: reviewContext.urls?.page ?? null, period,
            sharedFields: PUBLIC_PROFILE_FIELDS_V1.filter(field => policy.fields[field]),
            disclosure, preparationReason: !disclosure ? previewReason : null,
            omittedPrivateProjectCount: omittedCount,
            ...(picture && pictureCopy
              ? { renderPicture: () => <ReviewPictureBand picture={picture} data={pictureCopy.data} copyId={pictureCopy.copyId} /> }
              : {}),
            endToEndEncrypted: encryption === 'e2ee', indexable: policy.indexable,
            confirm: async () => { finish(true); }, cancel: () => finish(false),
          },
          onRequestClose: () => finish(false), onHostUnmount: () => finish(false),
          chrome: { kind: 'card', phonePresentation: 'sheet', testID: 'public-profile-review-modal',
            title: t('publicIdentity.review.titlePublish') },
          closeOnBackdrop: true,
        });
        signal.addEventListener('abort', abort, { once: true });
      });
    };
    setSubmitting(true);
    setNotice(null);
    try {
      const preparedLayout = await prepareLayout();
      if ('notice' in preparedLayout) {
        setNotice(preparedLayout.notice);
        return;
      }
      const { candidate } = preparedLayout;
      const submitted = { ...draft, layout: candidate.layout };
      const changed = resolvePublicProfileDraftChanges(record, submitted);
      if (!publishing && !changed.layout && !changed.appearance && !changed.metadata && !changed.period) return;
      // A new theme on the applied planet or None look reuses that look's own prepared form.
      if (draft.appearance.kind === 'applied' && changed.appearance && appliedAppearance)
        appearance = { ...appliedAppearance, theme: draftVisitorTheme(draft) };
      if (draft.appearance.kind === 'candidate') {
        const prepared = await prepareLook({
          serverId,
          value: draft.appearance.atmosphere,
        });
        if (prepared.status !== 'ready') {
          setNotice(
            t(
              prepared.reason === 'account_retired'
                ? 'publicIdentity.profile.reasons.preparation_unavailable'
                : 'publicIdentity.profile.reasons.asset_unavailable',
            ),
          );
          return;
        }
        appearance = {
          atmosphere: prepared.prepared,
          theme: draft.appearance.theme,
        };
      }
      const preparedAppearance = appearance ?? previewAppearance(draft, appliedAppearance);
      const outcome = publishing
        ? await execution.execute('account.public_profile.publish', {
            intent: 'publish', policy: draft.policy, metadataSelection: shareablePublicProfileDraftMetadata(draft), query,
            layout: candidate.selection, appearance: preparedAppearance,
          }, {
            ...(previewAdmission.current?.queryKey === queryKey
              ? { publicProfilePreviewAdmission: previewAdmission.current.pending } : {}),
            // Canonical preparation happens once before F2. Ask and dispatch retain
            // that exact effect; neither may silently reread different Usage facts.
            reviewPublicProfilePreparedAction: async effect => {
              if (effect.request.operation !== 'publish') return false;
              const body = effect.request.body;
              const view = projectPublicProfilePreview({ context: effect.publicationContext, policy: body.policy,
                metadata: body.metadata, snapshot: body.snapshot, layout: body.layout, appearance: body.appearance,
                relativePeriod: body.query.period.relative });
              return view ? review(view, body.policy, body.appearance,
                formatUsageCalendarPeriod(body.snapshot.period), effect.publicationContext, effect.omittedPrivateProjectCount ?? 0) : false;
            },
          })
        : await execution.execute('account.public_profile.update', {
            ...(changed.layout ? { layout: candidate.selection } : {}), ...(appearance ? { appearance } : {}),
            ...(changed.metadata ? { metadataSelection: shareablePublicProfileDraftMetadata(draft) } : {}), ...(changed.period ? { query } : {}),
          });
      if (!outcome.ok) {
        await reportPublicProfileMutationFailure(outcome, setNotice, recover);
        return;
      }
      setUndoable(null);
      const outcomeNotice = settlePublicProfileMutation(outcome.result, (acknowledged, omittedCount) => {
        acknowledgeDraft(acknowledged, submitted);
        setOmittedPrivateProjectCount(omittedCount);
        const inverse = !publishing && record ? publicProfileUndo(record, changed, appliedAppearance) : null;
        if (inverse && acknowledged) setUndoable({ inverse, acknowledged });
      });
      if (outcomeNotice) setNotice(outcomeNotice);
      else if (publishing && context?.urls?.page) {
        setNoticeState({ text: t('publicIdentity.editor.statusPublished'), tone: 'success', link: context.urls.page });
        // The first Publish in front of the owner plays the page's one signature; a reload or an Apply never does.
        setPublishMoment(moment => (moment ?? 0) + 1);
      }
      else setNotice(publishing ? t('publicIdentity.editor.published') : t('publicIdentity.editor.applied'), 'success');
      // The publication push owns the edition read; a confirmed write is not another invalidation.
    } catch {
      await reportPublicProfileMutationFailure(undefined, setNotice, recover);
    } finally {
      setSubmitting(false);
    }
  }, [
    prepareLayout,
    draft,
    context,
    record,
    prepareLook,
    serverId,
    encryption,
    execution,
    query,
    appliedAppearance,
    acknowledgeDraft,
    reload,
    setDraft,
  ]);

  // "Copied" only when the platform clipboard took the link; otherwise the link stays on the line to select.
  const copyLink = React.useCallback(async (link: string) => {
    const result = await execution.execute('clipboard.write', { text: link }).catch(() => null);
    if (result?.ok) setNoticeState(current => current?.link === link ? { ...current, copied: true } : current);
  }, [execution]);
  const undo = React.useCallback(async () => {
    const prior = undoable?.inverse;
    if (!prior) return;
    const reconcileUndo = () => {
      setUndoable(null);
      return reload();
    };
    setSubmitting(true);
    try {
      const outcome = await execution.execute('account.public_profile.update', prior);
      if (!outcome.ok) {
        await reportPublicProfileMutationFailure(outcome, setNotice, reconcileUndo);
        return;
      }
      setUndoable(null);
      const undoNotice = settlePublicProfileMutation(outcome.result, record => acknowledgeDraft(record));
      if (undoNotice) setNotice(undoNotice);
      else setNotice(t('publicIdentity.editor.undone'), 'success');
      // The same publication push settles Undo's edition without a second read.
    } catch {
      await reportPublicProfileMutationFailure(undefined, setNotice, reconcileUndo);
    } finally {
      setSubmitting(false);
    }
  }, [undoable, execution, acknowledgeDraft, reload]);

  if (state.kind === 'failed') {
    return (
      <ItemList style={{ paddingTop: 0 }}>
        <SettingsPageHeader title={t('publicIdentity.editor.title')} />
        <SurfaceStateCard
          kind="error"
          title={t('publicIdentity.profile.loadFailedTitle')}
          reason={t('publicIdentity.profile.loadFailedBody')}
          action={{ label: t('publicIdentity.profile.retry'), onPress: reload }}
          replacesContent
        />
      </ItemList>
    );
  }
  // A page has an address only with a username; without one there is nothing to prepare.
  if (context && !context.handle) {
    return (
      <ItemList style={{ paddingTop: 0 }}>
        <SettingsPageHeader title={t('publicIdentity.editor.title')} />
        <EmptyState
          testID="public-profile-editor-username-first"
          layout="page"
          scene="shipped"
          title={t('publicIdentity.profile.invitationTitle')}
          subtitle={t('publicIdentity.profile.usernameFirst')}
          primaryAction={{
            testID: 'public-profile-editor-choose-username',
            label: t('publicIdentity.profile.chooseUsername'),
            onPress: () => router.push(`${SETTINGS_ROUTES.account}?edit=username`),
          }}
        />
      </ItemList>
    );
  }
  const renderBand = draft
    ? profileBand(draft, recordAppearance, appliedPictureData, serverId, publishMoment)
    : undefined;
  const consentStatus = (
    <PublicProfileConsentStatus
      state={consent.state}
      onUndo={() => { void consent.undo(); }}
      onRetry={() => { void consent.retry(); }}
      onCheck={() => { void reload(); }}
    />
  );
  return (
    <ItemList style={{ paddingTop: 0 }} pageColumn="wide">
      {draft && labels ? (
        <PublicProfileWidgetPreviewProvider value={widgetPreview}>
        <PublicProfileEditor
          status={record?.state ?? 'draft'}
          renderEditBlocks={() => <PublicProfileWidgetArea widgetArea={widgetArea} clauses={areaUsage.clauses} />}
          mode={mode}
          onModeChange={setMode}
          changes={changeCount}
          ownerView={views?.owner ?? null}
          visitorView={views?.visitor ?? null}
          shellView={shellView}
          unavailable={nothingToShow
            ? { reason: awaitingReason, onRetry: () => setAttempt(value => value + 1) } : null}
          hiddenBlockIds={views?.hidden ?? new Set()}
          pageLabels={labels}
          usage={usage}
          storePublished={storePublished}
          renderBand={renderBand}
          singleColumn={singleColumn}
          notice={visibleNotice?.text ?? null}
          omittedPrivateProjectCount={omittedPrivateProjectCount}
          noticeTone={visibleNotice?.tone}
          noticeAction={undoable && visibleNotice?.tone === 'success'
            ? { label: t('publicIdentity.publicData.consent.undo'), onPress: () => { void undo(); } }
            : visibleNotice?.link ? { testID: 'public-profile-editor-copy-link', onPress: () => { void copyLink(visibleNotice.link!); },
                label: visibleNotice.copied ? t('publicIdentity.share.copied') : t('publicIdentity.share.copyLink') } : null}
          noticeDetail={visibleNotice?.link ? publicProfileLinkLabel(visibleNotice.link) : null}
          noticeMoment={visibleNotice?.link ? publishMoment : null}
          onNoticeEntered={settlePublishMoment}
          noticeSecondaryAction={visibleNotice?.link ? { testID: 'public-profile-editor-badge', label: t('publicIdentity.share.output_badge'),
            onPress: () => openUsageRecapComposer({ query: normalizeUsageQuery(query), serverId, initialOutput: 'badge' }, RecapCommandBridge) } : null}
          submitting={submitting || consent.state.kind === 'pending'}
          canSubmit={widgetArea.candidate !== null && !nothingToShow}
          consentStatus={panel === 'publicData' ? null : consentStatus}
          onSubmit={() => {
            void submit();
          }}
          renderTools={() => (
            <>
              <View ref={lookAnchor} collapsable={false}>
                <RoundButton
                  testID="public-profile-editor-look"
                  size="small"
                  display="secondary"
                  title={t('publicIdentity.editor.look')}
                  onPress={() => setPanel('look')}
                />
              </View>
              <View ref={detailsAnchor} collapsable={false}>
                <RoundButton
                  testID="public-profile-editor-details"
                  size="small"
                  display="secondary"
                  title={t('publicIdentity.details.button')}
                  onPress={() => setPanel('details')}
                />
              </View>
              <View ref={dataAnchor} collapsable={false}>
                <RoundButton
                  testID="public-profile-editor-public-data"
                  size="small"
                  display="secondary"
                  title={t('publicIdentity.editor.publicData')}
                  onPress={() => setPanel('publicData')}
                />
              </View>
              <LookPopover
                open={panel === 'look'}
                anchorRef={lookAnchor}
                onRequestClose={() => setPanel(null)}
              >
                <PublicProfileLookPanel
                  serverId={serverId}
                  value={draftLookPresentation(draft)}
                  onChange={(atmosphere) =>
                    setDraft((current) =>
                      current
                        ? {
                            ...current,
                            appearance: {
                              kind: 'candidate',
                              atmosphere,
                              theme: draftVisitorTheme(current),
                            },
                          }
                        : current,
                    )
                  }
                />
              </LookPopover>
              <LookPopover
                open={panel === 'details'}
                anchorRef={detailsAnchor}
                onRequestClose={() => setPanel(null)}
                accessibilityLabel={t('publicIdentity.details.button')}
              >
                {scope ? (
                  <PublicProfileDetailsPanel
                    scope={scope}
                    policy={draft.policy}
                    metadata={draft.metadata}
                    onMetadataChange={(metadata) => setDraft((current) => current ? { ...current, metadata } : current)}
                    period={draft.period}
                    onPeriodChange={(period) => setDraft((current) => current ? { ...current, period } : current)}
                    theme={draftVisitorTheme(draft)}
                    themeUnavailableReason={draft.appearance.kind === 'applied' && recordAppearance?.atmosphere.source === 'picture'
                      ? t('publicIdentity.details.themePicture') : null}
                    onThemeChange={(theme) => setDraft((current) => current ? setPublicProfileDraftTheme(current, theme) : current)}
                    hasAccountPhoto={Boolean(context?.identity.avatarUrl)}
                  />
                ) : null}
              </LookPopover>
              <LookPopover
                open={panel === 'publicData'}
                anchorRef={dataAnchor}
                onRequestClose={() => setPanel(null)}
                accessibilityLabel={t('publicIdentity.publicData.title')}
              >
                <PublicProfilePublicData
                  policy={draft.policy}
                  placements={views?.placements ?? null}
                  disabled={consent.state.kind === 'pending'}
                  status={panel === 'publicData' ? consentStatus : null}
                  onToggle={(field, shown) => { void consent.updateField(field, shown); }}
                />
              </LookPopover>
            </>
          )}
        />
        </PublicProfileWidgetPreviewProvider>
      ) : (
        <>
          <SettingsPageHeader title={t('publicIdentity.editor.title')} />
          <SurfaceStateCard
            testID="public-profile-editor-loading"
            kind="loading"
            title={t('publicIdentity.editor.preparing')}
            replacesContent
          />
        </>
      )}
    </ItemList>
  );
}

function profileBand(draft: PublicProfileDraft, applied: PublicProfileAppearanceV1 | null, appliedPictureData: string | null, serverId: string,
  publishMoment: number | null)
  : ((geometry: HappierPublicProfileHeroGeometry) => React.ReactNode) | undefined {
  const presentation = draftLookPresentation(draft);
  if (presentation.source === 'none') return undefined;
  return geometry => <View style={[styles.band, { height: geometry.bandHeightPx }]}>
    <PublishRiseBand moment={publishMoment} bandHeightPx={geometry.bandHeightPx}>
      <ProfileLookBand draft={draft} applied={applied} appliedPictureData={appliedPictureData} serverId={serverId} />
    </PublishRiseBand>
  </View>;
}

/** Only the band follows a drag; the profile editor and its draft stay untouched until admission. */
function ProfileLookBand(props: Readonly<{ draft: PublicProfileDraft; applied: PublicProfileAppearanceV1 | null;
  appliedPictureData: string | null; serverId: string }>) {
  const { draft, applied, appliedPictureData, serverId } = props;
  const preview = usePublicProfileAtmospherePreviewValue(serverId);
  if (!preview && draft.appearance.kind === 'applied' && applied?.atmosphere.source === 'picture') {
    // The applied picture is the reviewed public copy, painted with its frozen look as visitors' pages are.
    const picture = applied.atmosphere.picture;
    return <PublicPictureBand picture={picture} data={appliedPictureData} copyId={picture.ref.id} />;
  }
  const presentation = preview ?? draftLookPresentation(draft);
  const target = { publicProfile: presentation, draftServerId: serverId };
  return <AtmospherePreview target={target} frame="band" />;
}

function isPublicProfileUndoCurrent(
  undo: Readonly<{ inverse: PublicProfileUpdateIntentV1; acknowledged: PublicProfileOwnerRecordV1 }>,
  current: PublicProfileOwnerRecordV1 | null,
): boolean {
  if (current?.state !== 'published') return false;
  const { inverse, acknowledged } = undo;
  if (current === acknowledged) return true;
  return (!inverse.query || sameStrictJsonValue(current.query, acknowledged.query))
    && (!inverse.layout || sameStrictJsonValue(current.layout, acknowledged.layout))
    && (!inverse.appearance || sameStrictJsonValue(current.appearance, acknowledged.appearance))
    && (!inverse.metadataSelection || (sameStrictJsonValue(current.metadata, acknowledged.metadata)
      && sameStrictJsonValue(current.projectSelections, acknowledged.projectSelections)));
}

/** The members an Apply changed, as the edition it replaced held them; null when they cannot be put back. */
function publicProfileUndo(record: PublicProfileOwnerRecordV1, changed: ReturnType<typeof resolvePublicProfileDraftChanges>,
  appliedAppearance: PublicProfilePreparedAppearanceV1 | null): PublicProfileUpdateIntentV1 | null {
  if (changed.appearance && !appliedAppearance) return null;
  const prior = createPublicProfileDraft(record, { layout: { v: 1, items: [] } });
  const update = {
    ...(changed.layout && record.layout ? { layout: record.layout } : {}),
    ...(changed.appearance && appliedAppearance ? { appearance: appliedAppearance } : {}),
    ...(changed.metadata ? { metadataSelection: prior.metadata } : {}),
    ...(changed.period && record.query ? { query: record.query } : {}),
  };
  if (!Object.keys(update).length) return null;
  return update;
}

/** The review's picture at the public band's proportion, so the owner judges the crop visitors get. */
function ReviewPictureBand(props: React.ComponentProps<typeof PublicPictureBand>) {
  return <View style={styles.reviewBand}><PublicPictureBand {...props} /></View>;
}


function PublicProfileReviewModal(
  props: CustomModalInjectedProps &
    Readonly<{
      pageUrl: string | null;
      period: string;
      sharedFields: readonly (typeof PUBLIC_PROFILE_FIELDS_V1)[number][];
      disclosure: PublicProfileLocalPreviewViewV1 | null;
      preparationReason: PublicProfilePreparationUnavailableReasonV1 | null;
      omittedPrivateProjectCount: number;
      renderPicture?: () => React.ReactNode;
      endToEndEncrypted: boolean;
      indexable: boolean;
      confirm: () => Promise<void>;
      cancel: () => void;
    }>,
) {
  const [confirming, setConfirming] = React.useState(false);
  return (
    <PublicProfileReview
      kind="publish"
      pageUrl={props.pageUrl}
      period={props.period}
      sharedFields={props.sharedFields}
      disclosure={props.disclosure}
      preparationReason={props.preparationReason}
      omittedPrivateProjectCount={props.omittedPrivateProjectCount}
      renderPicture={props.renderPicture}
      endToEndEncrypted={props.endToEndEncrypted}
      indexable={props.indexable}
      confirming={confirming}
      setChrome={props.setChrome}
      onCancel={() => { props.cancel(); props.onClose(); }}
      onConfirm={() => {
        setConfirming(true);
        void props.confirm().finally(props.onClose);
      }}
    />
  );
}

const styles = StyleSheet.create(() => ({
  // The band's own frame is the horizon the first-publish rise comes up from.
  band: { width: '100%', overflow: 'hidden' },
  reviewBand: {
    width: '100%',
    aspectRatio:
      HAPPIER_PUBLIC_PROFILE_HERO_METRICS.rasterWidthPx.wide /
      HAPPIER_PUBLIC_PROFILE_HERO_METRICS.bandHeightPx.wide,
  },
}));
