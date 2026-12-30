import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { SavedSecretCatalogEntryV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';

import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SavedSecretCreateEditor } from '@/components/secrets/SavedSecretCreateEditor';
import { SavedSecretChoiceList } from '@/components/secrets/SavedSecretChoiceList';
import type { SavedSecretCatalogProjection } from '@/components/secrets/useSavedSecretCatalog';
import { HappierSegmentedChoice } from '@happier-dev/plugin-ui/presentation';
import { useHappierSegmentedChoiceColors } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ConnectedAccountGuide, ConnectedAccountGuideLink, type ConnectedAccountGuideContent } from '../account/ConnectedAccountGuide';
import { ConnectedServiceSetupFlowActions } from './ConnectedServiceSetupFlowBody';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { t } from '@/text';
import { presentProviderError } from '@/providers/connection/errorPresentation';
import type { ConnectSheetKeyRequest } from './ConnectedServiceSetupModal';

type KeyMode = 'new' | 'saved';
type KeyChoice = Readonly<{ kind: 'connected' | 'selected'; secretRef: string }>;
type BindingFailure = Extract<Awaited<ReturnType<NonNullable<ConnectSheetKeyRequest['commitBinding']>>>, { ok: false }>;

/**
 * The Connect sheet's body for a bare key (an API key, a token, a secret): New key | Saved key.
 * New key is the one Saved Secret create form; Saved key lists the keys the presenter ranked for this
 * request (own key = one press, it is the grant; someone else's waits for their OK once). The presenter
 * decides the order, which tab opens and which key is preselected; this body draws them, says why a row
 * leads, and reports the choice. The mode switch and search stay put while the list scrolls under them.
 */
export function ConnectKeySheetBody(
  props: Readonly<{
    catalog: SavedSecretCatalogProjection;
    /** The presenter's ranked, filtered keys: current link, then keys used for the same thing, then the rest. */
    linkableEntries: readonly SavedSecretCatalogEntryV1[];
    initialMode: KeyMode;
    preselected: string | null;
    loading: boolean;
    scope: AccountSettingsScope | null;
    /** The key the caller has linked now, and keys linked to the same thing elsewhere: the row says so. */
    currentRef?: string | null;
    sameTargetRefs?: readonly string[];
    /** The name a new key starts with ("DeepSeek key"); the person can change it. */
    suggestedName?: string;
    /** What the key is ("API key", "Token"): the value field's name; a bare secret keeps "Value". */
    valueLabel?: string;
    /** How to create this key, when what asked for it declares that; nothing to create for a saved one. */
    guide?: ConnectedAccountGuideContent | null;
    /** The primary's words for a requested key ("Save key"); a bare secret keeps "Save secret". */
    submitLabel?: string;
    commitBinding?: ConnectSheetKeyRequest['commitBinding'];
    onResult: (result: KeyChoice) => void;
    onCancel: () => void;
  }>,
) {
  const router = useRouter();
  const { theme } = useUnistyles();
  const segmentColors = useHappierSegmentedChoiceColors(theme);
  const linkable = props.linkableEntries;
  const hasSaved = linkable.length > 0;
  const [chosenMode, setChosenMode] = React.useState<KeyMode | null>(null);
  const mode: KeyMode = !hasSaved ? 'new' : (chosenMode ?? props.initialMode);
  const [chosenRef, setChosenRef] = React.useState<string | null>(null);
  const [binding, setBinding] = React.useState<Readonly<{
    choice: KeyChoice;
    failure: BindingFailure | null;
  }> | null>(null);
  const bindingInFlight = React.useRef(false);

  const accept = async (choice: KeyChoice) => {
    if (!props.commitBinding) {
      props.onResult(choice);
      return;
    }
    if (bindingInFlight.current) return;
    bindingInFlight.current = true;
    setBinding({ choice, failure: null });
    try {
      const result = await props.commitBinding(choice.secretRef);
      if (result.ok) props.onResult(choice);
      else setBinding({ choice, failure: result });
    } finally {
      bindingInFlight.current = false;
    }
  };
  const selectedRef =
    chosenRef ??
    (linkable.some((entry) => entry.ref === props.preselected)
      ? props.preselected
      : null);
  const selected = linkable.find((entry) => entry.ref === selectedRef) ?? null;

  const sameTarget = React.useMemo(
    () => new Set(props.sameTargetRefs ?? []),
    [props.sameTargetRefs],
  );

  const scopeKey = props.scope
    ? `${props.scope.serverId}:${props.scope.accountId}`
    : null;
  const approval = useActionApprovalContinuation({
    scopeKey: scopeKey ?? 'unbound:connect-key-sheet',
    serverId: props.scope?.serverId ?? '',
    onExecuted: () => {
      void props.catalog.reload().catch(() => undefined);
    },
  });
  const approvalId = approval.approvalId;
  const openApproval =
    approvalId && props.scope
      ? () =>
          router.pushRetainingCurrent(
            `/inbox/approvals/${encodeURIComponent(approvalId)}?serverId=${encodeURIComponent(props.scope!.serverId)}`,
          )
      : undefined;

  if (binding) {
    const failed = binding.failure;
    const failure = failed?.error ? presentProviderError(failed.error) : null;
    return (
      <View style={styles.body}>
        <SurfaceStateCard
          size="line"
          kind={failed ? 'error' : 'loading'}
          title={t(failed ? (failure?.titleKey ?? 'settingsProviders.errors.saveFailedTitle') : 'common.loading')}
          lineLayout={failed ? 'cause' : undefined}
          reason={failed ? t(failure?.descriptionKey ?? 'settingsProviders.errors.saveFailedDescription') : undefined}
          diagnosticCode={failure?.context.failureCause?.errorCode ?? failed?.error?.code}
        />
        {failed ? (
          <ConnectedServiceSetupFlowActions
            onCancel={props.onCancel}
            cancelTestID="connect-key-sheet:cancel"
            primary={{
              testID: 'connect-key-sheet:bind-retry',
              label: t('common.retry'),
              onPress: () => { void accept(binding.choice); },
            }}
          />
        ) : null}
      </View>
    );
  }

  if (props.loading) {
    // The opening decision waits for the catalog; the line holds the body's place meanwhile.
    return (
      <SurfaceStateCard
        testID="connect-key-sheet:loading"
        size="line"
        kind="loading"
        title={t('common.loading')}
      />
    );
  }

  // Why a row leads: in use here, or used elsewhere for the same thing; the order stays the presenter's.
  const rows = linkable.map((entry) => ({
    entry,
    note: props.currentRef && entry.ref === props.currentRef
      ? t('connectedServicesSetup.keyInUseHere')
      : sameTarget.has(entry.ref) ? t('connectedServicesSetup.keyUsedElsewhereForThis') : null,
  }));

  const guide = props.guide ?? null;
  // The Connect sheet's one key grammar (Credentials' API key form): where to create the key is a link beside its
  // field; the steps stay only for what that link cannot say, a value to copy or permissions to allow.
  const guideSteps = Boolean(guide?.copyValue || guide?.permissions?.length);

  return (
    <View style={styles.body} testID="connect-key-sheet">
      {hasSaved ? (
        <HappierSegmentedChoice
          accessibilityLabel={t('connectedServicesSetup.keyHowToAdd')}
          fill
          colors={segmentColors}
          segments={(['new', 'saved'] as const).map((key) => ({
            key,
            label: t(key === 'new' ? 'connectedServicesSetup.keyNew' : 'connectedServicesSetup.keySaved'),
            selected: mode === key,
            disabled: false,
            testID: `connect-key-sheet:mode:${key}`,
          }))}
          onSelect={(index) => setChosenMode(index === 0 ? 'new' : 'saved')}
        />
      ) : null}
      {mode === 'new' ? (
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.form}
          keyboardShouldPersistTaps="handled"
          testID="connect-key-sheet:new"
        >
          {guide && guideSteps ? <ConnectedAccountGuide guide={guide} stepsInLink /> : null}
          <SavedSecretCreateEditor
            scope={props.scope}
            presentation="sheet"
            initialName={props.suggestedName}
            valueLabel={props.valueLabel}
            valueLabelAction={guide ? <ConnectedAccountGuideLink guide={guide} /> : undefined}
            submitLabel={props.submitLabel}
            onCreatePersonal={props.catalog.personalMutations.create}
            sharedAvailable={props.catalog.sharedEnabled}
            approvalPending={approval.approvalPending}
            approvalId={approvalId}
            requestApproval={approval.requestApproval}
            onOpenApproval={openApproval}
            onCancel={props.onCancel}
            onCreated={(secretRef) => { void accept({ kind: 'connected', secretRef }); }}
          />
        </ScrollView>
      ) : (
        <>
          <SavedSecretChoiceList
            rows={rows}
            selectedRef={selectedRef}
            onChoose={setChosenRef}
            testIDPrefix="connect-key-sheet"
          />
          <ConnectedServiceSetupFlowActions
            onCancel={props.onCancel}
            cancelTestID="connect-key-sheet:cancel"
            primary={{
              testID: 'connect-key-sheet:use',
              label: selected
                ? t('connectedServicesSetup.keyUse', { name: selected.name! })
                : t('connectedServicesSetup.keySaved'),
              disabled: !selected,
              onPress: () => {
                if (selected) void accept({ kind: 'selected', secretRef: selected.ref });
              },
            }}
          />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The sheet bounds its height; the mode switch, search and actions stay, the list or form scrolls between them.
  body: {
    gap: theme.space.s16,
    flexShrink: 1,
    minHeight: 0,
  },
  scroll: {
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0,
  },
  form: {
    gap: theme.space.s16,
  },
}));
