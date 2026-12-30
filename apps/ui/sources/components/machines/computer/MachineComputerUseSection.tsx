import * as React from 'react';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { useServerScopedMachine } from '@/sync/store/hooks';

import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { MACHINE_SUB_PAGE_TITLE_KEYS } from '@/components/machines/page/machineSubPages';
import { Switch } from '@/components/ui/forms/Switch';
import { SettingCard, SettingCardRow } from '@/components/ui/lists/SettingCard';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { RowStatusLine } from '@/components/ui/status/RowStatusLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import {
  COMPUTER_PROVIDER_DISPLAY_NAMES,
  type ComputerProviderSettingsRow,
} from '@/sync/domains/computer/computerProviderSettings';
import {
  isComputerProviderSettingsMutationBusy,
  useComputerProviderRows,
  useComputerProviderSettings,
  type ComputerProviderSettingsMutation,
} from '@/sync/domains/computer/useComputerProviderSettings';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScope, useSettingsSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import type {
  ComputerProviderIdV1,
  ComputerUseSettingsV1,
} from '@happier-dev/protocol/computer/v1';
import { readComputerUseSettingsForMachine } from '@happier-dev/protocol/computer/v1';

import {
  resolveComputerProviderRowState,
  type ComputerProviderStatusKind,
} from './computerProviderRowState';

function describeProvider(provider: ComputerProviderIdV1): string {
  return provider === 'cua'
    ? t('computerUse.providers.cuaDescription')
    : t('computerUse.providers.agentDesktopDescription');
}

function statusText(kind: ComputerProviderStatusKind): string | null {
  return kind === 'none' ? null : t(`computerUse.providers.status.${kind}`);
}

/**
 * Computer control (Machine page): which providers agents may use to see and control this machine's
 * screen, each installed when turned on, and the one they use by default. The provider resolver on
 * the machine owns admission; this page only presents and changes the Account's preference.
 */
/** The exact Account's Computer control preferences for one machine; another Account's machine reads none. */
function useMachineComputerUseAccount(props: Readonly<{ serverId: string; machineId: string }>) {
  const activeAccountScope = useActiveServerAccountScope();
  const sameAccount =
    activeAccountScope !== null &&
    areServerProfileIdentifiersEquivalent(
      activeAccountScope.serverId,
      props.serverId,
    );
  const accountBindings = useServerCredentialAccountScopeBindings([
    props.serverId,
  ]);
  const accountLifetime = accountBindings.values().next().value ?? null;
  const machinePreferences = useSettingsSelector(settings => sameAccount
    ? readComputerUseSettingsForMachine(settings, props.machineId) : null, ['computerUseByMachineId']);
  return { sameAccount, accountLifetime, machinePreferences };
}

/** The providers' availability rows for a summary (Overview's How it's set up): the same read Settings uses, no mutations. */
export function useMachineComputerProviderRows(
  props: Readonly<{ serverId: string; machineId: string; online: boolean }>,
): readonly ComputerProviderSettingsRow[] {
  const { accountLifetime, machinePreferences } = useMachineComputerUseAccount(props);
  return useComputerProviderRows({
    machineId: props.machineId,
    serverId: props.serverId,
    accountLifetime,
    preferences: machinePreferences,
    enabled: props.online,
  }).providers;
}

/** Computer control's facts and changes for one machine, shared by its page and its Settings card. */
export function useMachineComputerUseController(
  props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    online: boolean;
  }>,
): MachineComputerUseSectionViewProps {
  const canManage = useServerScopedMachine(props.serverId, props.machineId, canManageMachine);
  const { sameAccount, accountLifetime, machinePreferences } = useMachineComputerUseAccount(props);
  const settings = useComputerProviderSettings({
    machineId: props.machineId,
    serverId: props.serverId,
    accountLifetime,
    preferences: machinePreferences,
    enabled: props.online,
  });
  const { preferences, providers, mutation } = settings;

  // An install failure stays on its row with a retry; a failed save has no row to stand on, so it is said once.
  React.useEffect(() => {
    if (mutation.phase === 'failed' && !mutation.provider) {
      const failure = mutation.failure;
      const title = t('computerUse.providers.saveFailed');
      const presentation = presentActionExecutionFailure(failure, title, { closedCodesOnly: true });
      alertActionFailure({ title, reason: presentation.reason, code: failure.errorCode, requestId: failure.requestId,
        context: Object.fromEntries(presentation.technicalDetails.filter(line => line.key !== 'code' && line.key !== 'requestId')
          .map(line => [line.key, line.value])) });
    }
  }, [mutation]);
  const { setProviderEnabled, installProvider, setDefaultProvider } = settings;
  const onToggle = React.useCallback(
    (row: ComputerProviderSettingsRow, next: boolean) => {
      void setProviderEnabled(row.provider, next);
    },
    [setProviderEnabled],
  );
  const onRepair = React.useCallback(
    (row: ComputerProviderSettingsRow) => {
      void (row.enabled
        ? installProvider(row.provider)
        : setProviderEnabled(row.provider, true));
    },
    [installProvider, setProviderEnabled],
  );
  const onChooseDefault = React.useCallback(
    (provider: ComputerProviderIdV1) => {
      void setDefaultProvider(provider);
    },
    [setDefaultProvider],
  );

  return {
    machineName: props.machineName,
    online: props.online,
    canManage,
    preferences,
    unavailable: accountLifetime !== null && !sameAccount,
    providers,
    mutation,
    onToggle,
    onRepair,
    onChooseDefault,
  };
}


export function MachineComputerUseSection(
  props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    online: boolean;
  }>,
) {
  return <MachineComputerUseSectionView {...useMachineComputerUseController(props)} />;
}

/**
 * Computer control in the machine's Settings (machine-surfaces-1204 b5): the provider agents use by default, chosen in
 * place, and each provider's switch as the card's rows with its state beside its name. Install failures and the
 * page's longer explanations stay on the Computer control page, which the card's title row opens.
 */
export function MachineComputerUseCard(
  props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    online: boolean;
    onOpen: () => void;
    showDivider?: boolean;
  }>,
) {
  usePreferredLanguage();
  const view = useMachineComputerUseController(props);
  const { preferences, providers, mutation } = view;
  const manage = view.canManage !== false;
  const enabled = providers.filter((row) => row.enabled);
  const choices = enabled.map((row) => ({ id: row.provider, title: COMPUTER_PROVIDER_DISPLAY_NAMES[row.provider] }));
  const defaultName = preferences ? COMPUTER_PROVIDER_DISPLAY_NAMES[preferences.defaultProvider] : null;
  const defaultValue = defaultName ? t('machineDetailPage.settingsTab.defaultChoice', { name: defaultName }) : undefined;
  return (
    <SettingCard
      testID="machine-settings-computer"
      controlIsField={Boolean(preferences && manage && choices.length > 1)}
      icon="desktop"
      title={t(MACHINE_SUB_PAGE_TITLE_KEYS.computer)}
      subtitle={t('machineDetailPage.settingsTab.computer')}
      showDivider={props.showDivider}
      control={preferences && manage && choices.length > 1 ? (
        <PolicyValueSelect
          testID="machine-settings-computer-default"
          label={t('computerUse.providers.defaultTitle')}
          value={defaultValue ?? ''}
          choices={choices}
          selectedId={preferences.defaultProvider}
          disabled={isComputerProviderSettingsMutationBusy(mutation)}
          onSelect={(id) => {
            const chosen = enabled.find((row) => row.provider === id);
            if (chosen) view.onChooseDefault(chosen.provider);
          }}
        />
      ) : undefined}
      value={preferences && !(manage && choices.length > 1) ? defaultValue : undefined}
      onPress={preferences && manage && choices.length > 1 ? undefined : props.onOpen}
      rowsEnd="switch"
      rows={preferences ? providers.map((row, index) => {
        const state = resolveComputerProviderRowState({ row, mutation, online: props.online });
        const name = COMPUTER_PROVIDER_DISPLAY_NAMES[row.provider];
        const testID = `machine-settings-computer-provider-${row.provider}`;
        return (
          <SettingCardRow
            key={row.provider}
            first={index === 0}
            testID={testID}
            label={name}
            meta={statusText(state.status.kind) ?? undefined}
            control={state.toggle ? (
              <Switch
                testID={`${testID}.switch`}
                value={state.toggle.value}
                disabled={state.toggle.disabled || !manage}
                accessibilityLabel={name}
                onValueChange={(next) => { if (manage) view.onToggle(row, next); }}
              />
            ) : undefined}
            onPress={state.toggle ? undefined : props.onOpen}
          />
        );
      }) : null}
    />
  );
}

export type MachineComputerUseSectionViewProps = Readonly<{
  machineName: string;
  online: boolean;
  canManage?: boolean;
  /** Null while the Account's preferences are not readable here. */
  preferences: ComputerUseSettingsV1 | null;
  /** The preferences belong to an Account this page cannot read (not merely still loading). */
  unavailable: boolean;
  providers: readonly ComputerProviderSettingsRow[];
  mutation: ComputerProviderSettingsMutation;
  onToggle: (row: ComputerProviderSettingsRow, next: boolean) => void;
  onRepair: (row: ComputerProviderSettingsRow) => void;
  onChooseDefault: (provider: ComputerProviderIdV1) => void;
}>;

/** The page body itself, from the provider rows and the current change. */
export function MachineComputerUseSectionView(
  props: MachineComputerUseSectionViewProps,
) {
  usePreferredLanguage();
  const { providers, mutation, preferences } = props;

  if (!preferences) {
    return (
      <ItemGroup surface="none">
        {props.unavailable ? (
          <SurfaceStateCard
            testID="machine-computer-use-unavailable"
            kind="unavailable"
            title={t('computerUse.providers.loadFailedTitle')}
          />
        ) : (
          <SurfaceStateCard
            testID="machine-computer-use-loading"
            kind="loading"
            title={t('common.loading')}
          />
        )}
      </ItemGroup>
    );
  }

  return (
    <ItemGroup
      testID="machine-computer-use-providers"
      title={t('computerUse.providers.sectionTitle')}
      description={t('computerUse.providers.sectionDescription')}
    >
      {providers.map((row) => {
        const state = resolveComputerProviderRowState({
          row,
          mutation,
          online: props.online,
        });
        const name = COMPUTER_PROVIDER_DISPLAY_NAMES[row.provider];
        const lockedReason = state.toggle?.lockedReason;
        const disabledReason = lockedReason === 'offline'
          ? t('computerUse.providers.offlineDescription')
          : lockedReason === 'unavailable' ? statusText('unavailable') : undefined;
        const text = disabledReason ?? statusText(state.status.kind);
        const testID = `machine-computer-use-provider-${row.provider}`;
        const failure = mutation.phase === 'failed' && mutation.provider === row.provider ? mutation.failure : undefined;
        const presentation = failure ? presentActionExecutionFailure(failure,
          t('computerUse.providers.status.failed'), { closedCodesOnly: true }) : null;
        const action = props.canManage !== false && state.action
          ? {
              label: t(ACTION_LABEL_KEYS[state.action]),
              onPress: () =>
                state.action === 'makeDefault'
                  ? props.onChooseDefault(row.provider)
                  : props.onRepair(row),
              testID: `${testID}.${state.action}`,
            }
          : null;
        return (
          <Item
            key={row.provider}
            testID={testID}
            title={name}
            subtitle={describeProvider(row.provider)}
            // The status line can end with its own link, so it sits outside the row's switch press.
            bottomElement={
              failure && presentation ? (
                <SurfaceStateCard
                  testID={`${testID}.status`}
                  kind="error"
                  size="line"
                  title={presentation.reason}
                  diagnosticCode={failure.errorCode}
                  diagnosticDetail={presentation.technicalDetails.filter(line => line.key !== 'code')
                    .map(line => `${line.label}: ${line.value}`).join('\n')}
                  action={action ?? undefined}
                />
              ) : text ? (
                <RowStatusLine
                  testID={`${testID}.status`}
                  text={text}
                  tone={state.status.tone}
                  busy={state.status.busy}
                  action={action}
                />
              ) : undefined
            }
            bottomElementInset="text"
            bottomElementOutsidePressable
            detail={state.toggle ? undefined : t('computerUse.providers.defaultTitle')}
            detailTestID={`${testID}.default`}
            rightElement={
              state.toggle ? (
                <Switch
                  testID={`${testID}.switch`}
                  value={state.toggle.value}
                  disabled={state.toggle.disabled || props.canManage === false}
                  accessibilityLabel={name}
                  accessibilityHint={disabledReason ?? undefined}
                  onValueChange={(next) => { if (props.canManage !== false) props.onToggle(row, next); }}
                />
              ) : undefined
            }
            showChevron={false}
          />
        );
      })}
    </ItemGroup>
  );
}

const ACTION_LABEL_KEYS = {
  install: 'computerUse.providers.install',
  retry: 'computerUse.providers.retry',
  makeDefault: 'computerUse.providers.makeDefault',
} as const;
