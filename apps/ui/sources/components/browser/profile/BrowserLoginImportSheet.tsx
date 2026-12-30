import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  BrowserLoginSourcesResultV1Schema,
  BrowserProfileLoginsImportResultV1Schema,
  type BrowserLoginImportFailureCodeV1,
  type BrowserLoginImportRecordV1,
  type BrowserProfileLoginsImportResultV1,
  type BrowserProfileLoginsImportV1,
} from '@happier-dev/protocol/browser/profile/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { HappierField, HappierRadioChoiceList, type HappierRadioChoiceOption } from '@happier-dev/plugin-ui/presentation';
import type { z } from 'zod/mini';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useSavedSecretCatalog } from '@/components/secrets/useSavedSecretCatalog';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { StringListField } from '@/components/ui/forms/StringListField';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SelectionListFilterChip } from '@/components/ui/selectionList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { createAnchoredSheetChrome } from '@/modal/components/card/anchoredSheetChrome';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import {
  useMachineDisplayNamesById,
  useMachineListForServer,
} from '@/sync/store/hooks';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { presentActionExecutionFailure, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { isMachineOnline } from '@/utils/sessions/machineUtils';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import {
  formatMachineDisplayNameParts,
  resolveMachineDisplayNameParts,
} from '@/utils/sessions/machineDisplayNames';
import { t } from '@/text';

/** The managed profile that receives the sign-ins: the page in view, on the Machine that runs it. */
export type BrowserLoginImportDestination = Readonly<{
  serverId: string;
  accountId: string;
  machineId: string;
  browserSessionId: string;
  viewId: string;
  profileId: string;
  profileName: string | null;
  /** The site the sign-ins are wanted for; the person can change it. */
  site?: string;
}>;

type Kind = BrowserProfileLoginsImportV1['kind'];
type Sources = z.infer<typeof BrowserLoginSourcesResultV1Schema>;
type SourceRead = Readonly<
  | { machineId: string; state: 'loading' }
  | { machineId: string; state: 'failed' }
  | { machineId: string; state: 'ready'; sources: Sources }
>;
type ImportOutcome =
  | BrowserProfileLoginsImportResultV1
  | Readonly<{ status: 'actionFailed'; failure: ReturnType<typeof presentActionExecutionFailure> }>;

type Phase = Readonly<
  | { kind: 'editing' }
  | { kind: 'importing' }
  | { kind: 'settled'; result: ImportOutcome }
>;

const execute = createFrontDoorActionExecute();

/** Opens the import sheet over the browser: anchored on wide layouts, a bottom sheet on phones. `onClosed` hears whether anything was imported. */
export function presentBrowserLoginImportSheet(
  destination: BrowserLoginImportDestination,
  onClosed?: (imported: boolean) => void,
): string {
  let imported = false;
  const closed = onClosed && (() => onClosed(imported));
  return Modal.show({
    component: BrowserLoginImportSheet,
    props: { destination, onImported: () => { imported = true; } },
    chrome: {
      ...createAnchoredSheetChrome({
        header: 'question',
        title: t('browserShell.loginImport.title'),
        subtitle: t('browserShell.loginImport.purpose'),
        testID: 'browser-login-import',
      }),
      bodyScroll: 'auto',
    },
    webPlacement: 'top',
    closeOnBackdrop: false,
    ...(closed ? { onDismissRequest: closed, onHostUnmount: closed } : {}),
  });
}

/** A typed address or bare host ("github.com") as the site URL the source read expects; null when it is not one. */
function siteUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `${/^(?:localhost|127\.0\.0\.1)(?::|\/|$)/i.test(trimmed) ? 'http' : 'https'}://${trimmed}`,
    );
    return url.hostname.includes('.') || url.hostname === 'localhost'
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

/** A site as a person reads it: without the scheme the address would get anyway. */
function shownSite(site: string | undefined): string {
  if (!site) return '';
  const bare = site.replace(/^https?:\/\//i, '');
  return siteUrl(bare) === siteUrl(site) ? bare : site;
}

function codeLabel(
  code: BrowserLoginImportFailureCodeV1,
  sourceBrowser?: string | null,
): string {
  // A locked source is usually the browser still open on that Machine: name it when it is known.
  if (code === 'source_locked' && sourceBrowser)
    return t('browserShell.loginImport.sourceLockedNamed', {
      browser: sourceBrowser,
    });
  return t(`browserShell.loginImport.codes.${code}`);
}

/**
 * The row title for a source profile. Chrome-family labels already name their browser
 * ("Chrome · Work"); a Firefox label is the bare profile name, so it gains the same lead.
 */
function sourceTitle(source: Readonly<{ browser: Sources['sources'][number]['browser']; label: string }>): string {
  if (source.browser !== 'firefox') return source.label;
  const browser = t('browserShell.loginImport.browsers.firefox');
  return source.label === browser || source.label.startsWith(`${browser} ·`)
    ? source.label
    : `${browser} · ${source.label}`;
}

/** The browser a source runs in, for "Close Chrome": the label's lead before " · ". */
function sourceBrowserName(source: Readonly<{ browser: Sources['sources'][number]['browser']; label: string }> | undefined): string | null {
  if (!source) return null;
  if (source.browser === 'firefox') return t('browserShell.loginImport.browsers.firefox');
  return source.label.split(' · ')[0]?.trim() || null;
}

/** The causes whose next step the result section says once, above the rows each one explains. */
const NEXT_STEP_CODES = ['app_bound_encryption', 'partition_unsupported'] as const;

function recordDetail(record: BrowserLoginImportRecordV1): string {
  if (record.reason === 'this passkey tracks a usage counter')
    return t('browserShell.loginImport.counterReason');
  if (record.status === 'imported')
    return t('browserShell.loginImport.status.imported');
  return record.code
    ? codeLabel(record.code)
    : t(`browserShell.loginImport.status.${record.status}`);
}

/**
 * Bring cookies or passkeys into the managed browser profile in view. The source list is read from the
 * chosen Machine only while this sheet is open; Import is the person's one confirmation of the exact
 * selection, and the shared `browser.profile.logins.import` Action does the rest. Nothing here reads a
 * cookie or a key.
 */
export function BrowserLoginImportSheet(
  props: CustomModalInjectedProps &
    Readonly<{ destination: BrowserLoginImportDestination; onImported?: () => void }>,
) {
  const { destination } = props;
  const { theme } = useUnistyles();
  const styles = stylesheet;
  const fieldTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const [kind, setKind] = React.useState<Kind>('cookies');
  const [sourceMachine, setSourceMachine] = React.useState<{
    id: string;
    label?: string;
    qualifier?: string;
  }>({ id: destination.machineId });
  const sourceMachineId = sourceMachine.id;
  const [sourceKey, setSourceKey] = React.useState<string | null>(null);
  const [sites, setSites] = React.useState<string[]>([shownSite(destination.site)]);
  const [passkeyRefs, setPasskeyRefs] = React.useState<readonly string[]>([]);
  const [phase, setPhase] = React.useState<Phase>({ kind: 'editing' });
  const [read, setRead] = React.useState<SourceRead>({
    machineId: destination.machineId,
    state: 'loading',
  });
  const [readAttempt, setReadAttempt] = React.useState(0);
  const importController = React.useRef<AbortController | null>(null);

  const machines = useMachineListForServer(destination.serverId) ?? [];
  const sourceMachinePresence = useMachinePresenceSummary(destination.serverId, sourceMachineId);
  const machineIds = React.useMemo(
    () => [
      ...new Set([
        destination.machineId,
        ...machines.filter((m) => isMachineOnline(m)).map((m) => m.id),
      ]),
    ],
    [destination.machineId, machines],
  );
  const machineNames = useMachineDisplayNamesById(machineIds, { serverId: destination.serverId });
  // Machines shown together are named together: a same-named sibling gets the suffix that tells it apart.
  const machineParts = React.useMemo(() => {
    const machineIdSet = new Set(machineIds);
    return resolveMachineDisplayNameParts(
      machines.filter((m) => machineIdSet.has(m.id)),
    );
  }, [machineIds, machines]);
  const selectedMachineParts = machineParts.get(sourceMachineId);
  const machineName = (id: string) => {
    const parts = machineParts.get(id);
    return parts
      ? formatMachineDisplayNameParts(parts)
      : (machineNames[id] ?? t('browserShell.loginImport.unnamedMachine'));
  };

  // The source inventory is private to its Machine and read only while the Cookies arm is open.
  React.useEffect(() => {
    if (kind !== 'cookies') return;
    const controller = new AbortController();
    setRead({ machineId: sourceMachineId, state: 'loading' });
    void machineRpcWithServerScope<unknown, Record<string, never>>({
      serverId: destination.serverId,
      accountId: destination.accountId,
      machineId: sourceMachineId,
      method: RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES,
      payload: {},
      signal: controller.signal,
    }).then(
      (raw) => {
        if (controller.signal.aborted) return;
        const parsed = BrowserLoginSourcesResultV1Schema.safeParse(raw);
        setRead(
          parsed.success
            ? {
                machineId: sourceMachineId,
                state: 'ready',
                sources: parsed.data,
              }
            : { machineId: sourceMachineId, state: 'failed' },
        );
      },
      () => {
        if (!controller.signal.aborted)
          setRead({ machineId: sourceMachineId, state: 'failed' });
      },
    );
    return () => controller.abort();
  }, [
    destination.accountId,
    destination.serverId,
    kind,
    readAttempt,
    sourceMachineId,
  ]);
  React.useEffect(() => () => importController.current?.abort(), []);

  const sources = read.state === 'ready' ? read.sources : null;
  const chosenSource =
    sources?.sources.find(
      (source) => `${source.browser}:${source.profileId}` === sourceKey,
    ) ?? (sources?.sources.length === 1 ? sources.sources[0] : undefined);
  const siteUrls = sites.map(siteUrl);
  const typedSites = sites.filter((site) => site.trim().length > 0);
  const catalog = useSavedSecretCatalog({
    scope: { serverId: destination.serverId, accountId: destination.accountId },
    includeMaterial: false,
  });
  const passkeys = catalog.entries.filter(
    (entry) =>
      entry.relationship === 'owner' && entry.storage?.kind === 'passkey',
  );

  const input: BrowserProfileLoginsImportV1 | null =
    kind === 'cookies'
      ? chosenSource &&
        typedSites.length > 0 &&
        siteUrls.every((url, index) => url || !sites[index]?.trim())
        ? {
            kind: 'cookies',
            machineId: destination.machineId,
            browserSessionId: destination.browserSessionId,
            viewId: destination.viewId,
            profileId: destination.profileId,
            sourceMachineId,
            source: {
              browser: chosenSource.browser,
              profileId: chosenSource.profileId,
            },
            sites: siteUrls.filter((url): url is string => url !== null),
          }
        : null
      : passkeyRefs.length > 0
        ? {
            kind: 'passkeys',
            machineId: destination.machineId,
            browserSessionId: destination.browserSessionId,
            viewId: destination.viewId,
            profileId: destination.profileId,
            refs: [...passkeyRefs],
          }
        : null;

  const runImport = async () => {
    if (!input || phase.kind === 'importing') return;
    const controller = new AbortController();
    importController.current = controller;
    setPhase({ kind: 'importing' });
    const response = await execute.confirmed(
      'browser.profile.logins.import',
      input,
      {
        surface: 'ui',
        serverId: destination.serverId,
        expectedAccountId: destination.accountId,
        signal: controller.signal,
      },
    );
    if (importController.current !== controller) return;
    importController.current = null;
    let result: ImportOutcome;
    if (controller.signal.aborted) {
      result = { status: 'unavailable', code: 'canceled' };
    } else if (!response.ok) {
      result = {
        status: 'actionFailed',
        failure: presentActionExecutionFailure(response, t('common.requestFailed'), {
          closedCodesOnly: true,
          outcomeUnknownMessage: t('browserShell.loginImport.codes.import_unknown'),
        }),
      };
    } else {
      const parsed = BrowserProfileLoginsImportResultV1Schema.safeParse(response.result);
      result = parsed.success ? parsed.data : { status: 'unavailable', code: 'import_unknown' };
    }
    if (result.status === 'completed' && result.records.some((record) => record.status === 'imported')) props.onImported?.();
    setPhase({ kind: 'settled', result });
  };
  const cancel = () => {
    if (phase.kind === 'importing') {
      importController.current?.abort();
      return;
    }
    props.onClose();
  };

  const busy = phase.kind === 'importing';
  const intoProfile = destination.profileName ?? t('browserShell.loginImport.thisBrowser');
  const intoMachine = machineName(destination.machineId);

  const settled = phase.kind === 'settled' ? phase.result : null;
  const onBackToEditing = useEventCallback(() => setPhase({ kind: 'editing' }));
  const onCancel = useEventCallback(cancel);
  const onRunImport = useEventCallback(() => {
    void runImport();
  });
  const isSettled = settled !== null;
  const showRetry = settled?.status === 'actionFailed'
    || (settled?.status === 'unavailable' && settled.code !== 'canceled');
  const importDisabled = !input || busy;
  // The card's footer holds the decision, so it stays in view while the body scrolls (sibling:
  // DeploymentLinkMachineSheet). Without card chrome (an embedding host) it ends the body.
  const footer = React.useMemo(() => isSettled ? (
    <ModalCardFooterActions>
      {showRetry ? (
        <RoundButton testID="browser-login-import:back" display="secondary" title={t('common.retry')} onPress={onBackToEditing} />
      ) : null}
      <RoundButton testID="browser-login-import:done" title={t('browserShell.loginImport.done')} onPress={props.onClose} />
    </ModalCardFooterActions>
  ) : (
    // On a phone the head's X closes the sheet; an import that runs is stopped here, so Cancel stays then.
    <ModalCardFooterActions cancel={{ testID: 'browser-login-import:cancel', onPress: onCancel }} phoneCancel={busy}>
      <RoundButton
        testID="browser-login-import:import"
        title={busy ? t('browserShell.loginImport.importing') : t('browserShell.loginImport.import')}
        loading={busy}
        disabled={importDisabled}
        onPress={onRunImport}
      />
    </ModalCardFooterActions>
  ), [isSettled, showRetry, onBackToEditing, props.onClose, onCancel, busy, importDisabled, onRunImport]);
  const { setChrome } = props;
  const chrome = React.useMemo(() => ({
    kind: 'card' as const,
    // `null` takes the opening's line away: an outcome doesn't promise signed-in pages.
    subtitle: isSettled ? null : t('browserShell.loginImport.purpose'),
    footer,
  }), [isSettled, footer]);
  useModalCardChrome(setChrome, chrome);
  React.useEffect(() => () => setChrome?.(null), [setChrome]);
  const frame = (testID: string, children: React.ReactNode) => (
    <CorePluginUiPresentationScope inherit>
      <ListPresentationProvider value="page" pageInsets="contained">
        <View testID={testID} style={[styles.frame, { paddingHorizontal: gutter }]}>
          {children}
          {setChrome ? null : footer}
        </View>
      </ListPresentationProvider>
    </CorePluginUiPresentationScope>
  );

  if (settled) return frame('browser-login-import:result', (
    <ResultBody
      result={settled}
      into={t('browserShell.loginImport.intoValue', { profile: intoProfile, machine: intoMachine })}
      sourceBrowser={kind === 'cookies' ? sourceBrowserName(chosenSource) : null}
    />
  ));

  const sourceOptions: readonly HappierRadioChoiceOption[] = [
    ...(sources?.sources ?? []).map((source) => {
      const key = `${source.browser}:${source.profileId}`;
      return {
        id: key,
        testID: `browser-login-import:source:${key}`,
        title: sourceTitle(source),
        description: machineName(sourceMachineId),
        leading: <Icon name="laptop" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
      };
    }),
    // A browser Happier can't read from says why, and can't be chosen.
    ...(sources?.unsupported ?? []).map((entry) => ({
      id: `unsupported:${entry.browser}`,
      testID: `browser-login-import:unsupported:${entry.browser}`,
      title: t(`browserShell.loginImport.browsers.${entry.browser}`),
      description: entry.code === 'source_unavailable' ? t('browserShell.loginImport.notInstalled') : codeLabel(entry.code),
      leading: <Icon name="laptop" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
      disabled: true,
    })),
  ];

  return frame('browser-login-import:form', (
    <>
      {setChrome ? null : (
        <Text variant="body" style={styles.quiet}>
          {t('browserShell.loginImport.purpose')}
        </Text>
      )}
      <SegmentedTabBar<Kind>
        role="radiogroup"
        accessibilityLabel={t('browserShell.loginImport.kindTitle')}
        testIDPrefix="browser-login-import:kind"
        labelSize="field"
        tabs={[
          { id: 'cookies', label: t('browserShell.loginImport.kindCookies') },
          { id: 'passkeys', label: t('browserShell.loginImport.kindPasskeys') },
        ]}
        activeTabId={kind}
        disabled={busy}
        onSelectTab={setKind}
      />

      {kind === 'cookies' ? (
        <>
          <HappierField
            theme={fieldTheme}
            label={t('browserShell.loginImport.fromTitle')}
            // The source Machine is a choice among many, so one chooser beside the label
            // (the Machine chip used across the app) rather than a row per Machine.
            labelAction={
              machineIds.length > 1 || !machineIds.includes(sourceMachineId) ? (
                <SelectionListFilterChip
                  filter={{
                    id: 'source-machine',
                    label: t('browserShell.loginImport.fromTitle'),
                    testID: 'browser-login-import:source-machine',
                    valueLabel:
                      selectedMachineParts?.name ??
                      sourceMachine.label ??
                      machineName(sourceMachineId),
                    valueQualifier: selectedMachineParts
                      ? selectedMachineParts.hint ?? undefined
                      : sourceMachine.qualifier,
                    icon: (
                      <Icon
                        name="laptop"
                        size={ICON_SIZE.sm}
                        color={theme.colors.text.secondary}
                      />
                    ),
                    ...(sourceMachinePresence.presenceOnline == null ? {} : {
                      presence: sourceMachinePresence.presenceOnline ? 'online' as const : 'offline' as const,
                    }),
                    disabled: busy,
                    options: machineIds.map((id) => ({
                      id,
                      label: machineName(id),
                    })),
                    selectedId: sourceMachineId,
                    onChange: (id) => {
                      const parts = machineParts.get(id);
                      setSourceMachine({
                        id,
                        label: parts?.name ?? machineName(id),
                        qualifier: parts?.hint ?? undefined,
                      });
                      setSourceKey(null);
                    },
                  }}
                />
              ) : undefined
            }
          >
            {read.state === 'failed' ? (
              <SurfaceStateCard
                testID="browser-login-import:sources-failed"
                kind="error"
                size="line"
                title={t('browserShell.loginImport.sourcesFailed')}
                action={{
                  label: t('common.retry'),
                  testID: 'browser-login-import:sources-retry',
                  onPress: () => setReadAttempt((n) => n + 1),
                }}
              />
            ) : (
              <>
                {sources?.sources.length === 0 ? (
                  <SurfaceStateCard testID="browser-login-import:sources-empty" kind="empty" size="line" title={t('browserShell.loginImport.sourcesEmpty')} />
                ) : null}
                {sources !== null && sourceOptions.length === 0 ? null : (
                  <HappierRadioChoiceList
                    presentation="rows"
                    theme={fieldTheme}
                    accessibilityLabel={sources === null ? t('browserShell.loginImport.sourcesLoading') : t('browserShell.loginImport.fromTitle')}
                    options={sourceOptions}
                    value={chosenSource ? `${chosenSource.browser}:${chosenSource.profileId}` : null}
                    onChange={setSourceKey}
                    disabled={busy}
                    loadingRows={{ count: 2, leading: true, testID: 'browser-login-import:sources-loading' }}
                  />
                )}
              </>
            )}
          </HappierField>
          <HappierField theme={fieldTheme} label={t('browserShell.loginImport.sitesTitle')}>
            <StringListField
              testID="browser-login-import:sites"
              values={sites}
              onChange={setSites}
              rows={{ icon: 'globe', note: t('browserShell.loginImport.sitesDescription') }}
              itemLabel={(position) => t('browserShell.loginImport.siteLabel', { position })}
              removeLabel={(position) => t('browserShell.loginImport.siteRemove', { position })}
              addLabel={t('browserShell.loginImport.siteAdd')}
              itemPlaceholder="github.com"
              disabled={busy}
              itemError={(index) => sites[index]?.trim() && !siteUrls[index] ? t('browserShell.loginImport.siteInvalid') : null}
            />
          </HappierField>
        </>
      ) : (
        <HappierField theme={fieldTheme} label={t('browserShell.loginImport.passkeysTitle')}>
          {passkeys.length > 0 ? (
            <ItemGroup header="none" surface="choices" constrainToContentWidth={false}>
              {passkeys.map((entry) => {
                const chosen = passkeyRefs.includes(entry.ref);
                return (
                  <Item
                    key={entry.ref}
                    testID={`browser-login-import:passkey:${entry.ref}`}
                    title={entry.name ?? t('secrets.catalog.unavailableName')}
                    leftElement={(
                      <View style={styles.passkeyLead}>
                        <SelectionCheckGlyph state={chosen ? 'checked' : 'unchecked'} />
                        <Icon name="key" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                      </View>
                    )}
                    accessibilityRole="checkbox"
                    accessibilityChecked={chosen}
                    showChevron={false}
                    disabled={busy || entry.materialStatus !== 'ready'}
                    onPress={() => setPasskeyRefs((current) => chosen ? current.filter((ref) => ref !== entry.ref) : [...current, entry.ref])}
                  />
                );
              })}
            </ItemGroup>
          ) : catalog.status === 'loading' || catalog.status === 'refreshing' ? (
            <SurfaceStateCard
              testID="browser-login-import:passkeys-loading"
              kind="loading"
              size="line"
              title={t('common.loading')}
              accessibilitySemantics="status"
            />
          ) : catalog.error ? (
            <SurfaceStateCard
              testID="browser-login-import:passkeys-failed"
              kind="error"
              size="line"
              title={resolveActionExecutionErrorMessage(catalog.errorCause, t('secrets.catalog.operationFailed'), { safeToRetry: true })}
              accessibilitySemantics="alert"
              action={{
                label: t('common.retry'),
                testID: 'browser-login-import:passkeys-retry',
                onPress: catalog.reload,
              }}
            />
          ) : (
            <SurfaceStateCard testID="browser-login-import:passkeys-empty" kind="empty" size="line" title={t('browserShell.loginImport.passkeysEmpty')} />
          )}
        </HappierField>
      )}

      {/* Who can use what is brought in stands right under where it goes. */}
      <HappierField
        theme={fieldTheme}
        label={t('browserShell.loginImport.intoTitle')}
        hint={kind === 'cookies' ? t('browserShell.loginImport.disclosure') : t('browserShell.loginImport.disclosurePasskeys')}
      >
        <ItemGroup header="none" surface="choices" constrainToContentWidth={false}>
          <Item
            testID="browser-login-import:into"
            title={intoProfile}
            subtitle={intoMachine}
            mode="info"
            showChevron={false}
            icon={<Icon name="browsers" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
          />
        </ItemGroup>
      </HappierField>
    </>
  ));
}

/** What happened, item by item: a completed import can still hold skipped and refused entries. */
function ResultBody(
  props: Readonly<{
    result: ImportOutcome;
    into: string;
    /** The source's browser ("Chrome"), so a locked source can say which one to close. */
    sourceBrowser: string | null;
  }>,
) {
  const { theme } = useUnistyles();
  const fieldTheme = usePluginUiTheme(theme);
  const { result } = props;
  if (result.status !== 'completed') {
    const canceled =
      result.status === 'unavailable' && result.code === 'canceled';
    const reference = result.status === 'actionFailed'
      ? result.failure.technicalDetails.find((detail) => detail.key === 'requestId')
      : undefined;
    const title = result.status === 'actionFailed'
      ? result.failure.reason
      : result.status === 'needs_source'
        ? t('browserShell.loginImport.sourcesEmpty')
        : codeLabel(result.code, props.sourceBrowser);
    return (
      <HappierField theme={fieldTheme} label={canceled ? t('browserShell.loginImport.canceledTitle') : t('browserShell.loginImport.failedTitle')}>
      <ItemGroup header="none" surface="choices" constrainToContentWidth={false}>
        <Item
          testID="browser-login-import:outcome"
          title={title}
          subtitle={reference ? `${reference.label}: ${reference.value}` : undefined}
          subtitleLines={0}
          icon={
            canceled ? undefined : (
              <Icon
                name="warning"
                size={ICON_SIZE.md}
                color={theme.colors.state.warning.foreground}
              />
            )
          }
          titleLines={0}
          mode="info"
          showChevron={false}
          showDivider={false}
        />
      </ItemGroup>
      </HappierField>
    );
  }
  const imported = result.records.filter(
    (record) => record.status === 'imported',
  ).length;
  // A skipped cause (Chrome's app-bound cookies, a container) is said briefly on each row; its next step
  // is said once, in the section's description above them.
  const nextSteps = NEXT_STEP_CODES.filter((code) =>
    result.records.some((record) => record.code === code),
  ).map((code) => t(`browserShell.loginImport.nextSteps.${code}`));
  return (
    <HappierField
      theme={fieldTheme}
      label={result.records.length === 0
        ? t('browserShell.loginImport.resultNone')
        : t('browserShell.loginImport.resultSummary', { imported, total: result.records.length })}
      description={[props.into, ...nextSteps].join('\n')}
    >
      {result.records.length === 0 ? null : <ItemGroup header="none" surface="choices" constrainToContentWidth={false}>
      {result.records.map((record, index) => (
        <Item
          key={`${record.domain}:${record.name}:${index}`}
          testID={`browser-login-import:record:${index}`}
          title={
            record.name ? `${record.domain} · ${record.name}` : record.domain
          }
          subtitle={recordDetail(record)}
          subtitleLines={0}
          icon={
            <Icon
              name={
                record.status === 'imported' ? 'check-circle' : 'warning-circle'
              }
              size={ICON_SIZE.md}
              color={
                record.status === 'failed'
                  ? theme.colors.state.warning.foreground
                  : theme.colors.text.secondary
              }
            />
          }
          mode="info"
          showChevron={false}
          showDivider={index < result.records.length - 1}
        />
      ))}
      </ItemGroup>}
    </HappierField>
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  frame: { gap: theme.space.s16, paddingBottom: theme.space.s16 },
  passkeyLead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
  quiet: { color: theme.colors.text.secondary },
}));
