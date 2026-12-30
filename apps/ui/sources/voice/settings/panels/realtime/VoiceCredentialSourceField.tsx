import * as React from 'react';

import type {
  PluginContributionIdentityV1} from '@happier-dev/protocol/plugins/contribution-identity';
import type {
  QualifiedConnectedAccountPurposeBindingTargetV1} from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type {
  VoiceCredentialDeclaration,
  VoiceProviderContribution,
} from '@happier-dev/protocol/plugins/contributions/voice';
import type {
  VoiceCredentialSourceSelection} from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';

import {
  DropdownMenu,
  type DropdownMenuItem,
} from '@/components/ui/forms/dropdown/DropdownMenu';
import { useProfile } from '@/sync/store/hooks';
import { storage, useSetting } from '@/sync/domains/state/storage';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { selectConnectedMetadataLabels, useConnectedMetadataCatalog } from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import { tLoose } from '@/text';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { fireAndForget } from '@/utils/system/fireAndForget';
import {
  useProjectedConnectedServicesRegistry,
  useProjectedPluginLocalizedTextResolver,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { resolveQualifiedConnectedServiceRegistryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { getConnectedAccountAuthentication } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { presentQualifiedConnectedAccountTarget } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import {
  resolveAccountVoiceCredentialSourceSelection,
} from '@/voice/credentials/accountVoiceCredential';
import { resolveVoiceConnectedAccountTargetEligibility } from '@/voice/credentials/sourceEligibility';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { presentSettingWriteFailure } from '@/components/settings/shell/writeFailure';
import { voiceCredentialSettingAnchor } from '@/voice/settings/voiceContributedSettingsDeclarations';
import { presentActionTurnedOffNoticeIfOff } from '@/sync/ops/actions/actionTurnedOffNotice';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import { useSavedSecretCatalog } from '@/components/secrets/useSavedSecretCatalog';

type SourceRow = Readonly<{
  item: DropdownMenuItem;
  selection: VoiceCredentialSourceSelection;
  usable: boolean;
}>;

const NONE_SELECTION = Object.freeze({ kind: 'none' as const });
const EMPTY_CONNECTED_ACCOUNTS = Object.freeze([]) as readonly NonNullable<ReturnType<typeof useProfile>['connectedAccountsV4']>[number][];
const EMPTY_CONNECTED_ACCOUNT_GROUPS = Object.freeze([]) as readonly NonNullable<ReturnType<typeof useProfile>['connectedAccountGroupsV4']>[number][];

function serviceKey(service: PluginContributionIdentityV1): string {
  return `${service.pluginId}\u0000${service.localId}`;
}

export type VoiceCredentialSourceFieldStatus = Readonly<{
  selection: VoiceCredentialSourceSelection;
  usable: boolean;
}>;

function targetId(target: QualifiedConnectedAccountPurposeBindingTargetV1): string {
  return target.kind === 'account'
    ? JSON.stringify(['account', target.account.service.pluginId, target.account.service.localId, target.account.accountId])
    : JSON.stringify(['group', target.service.pluginId, target.service.localId, target.groupId]);
}

function selectionId(selection: VoiceCredentialSourceSelection): string {
  return selection.kind === 'connectedAccount'
    ? targetId(selection.target)
    : selection.kind;
}

export function VoiceCredentialSourceField(props: Readonly<{
  contribution: PluginContributionIdentityV1;
  declaration: VoiceProviderContribution;
  credentials: VoiceCredentialDeclaration;
  popoverBoundaryRef?: React.RefObject<any> | null;
  onStatusChanged?: (status: VoiceCredentialSourceFieldStatus) => void;
  isCurrent?: () => boolean;
}>) {
  const voiceSettingsV1 = useSetting('voiceSettingsV1');
  const secrets = useSetting('secrets');
  const settings = React.useMemo(() => ({ voiceSettingsV1, secrets }), [voiceSettingsV1, secrets]);
  const labelsByKey = useConnectedMetadataCatalog(undefined, selectConnectedMetadataLabels);
  const expectedSettingsScope = useAccountSettingsScope();
  const sourceAction = useMountedActionExecution(expectedSettingsScope);
  const purposes = useConnectedAccountCatalog('purposes', expectedSettingsScope);
  const connectedPurposes = purposes.status === 'ready' && !purposes.stale ? purposes.value : null;
  const savedSecretCatalog = useSavedSecretCatalog();
  const connectedAccountsV4 = useProfile((profile) => profile.connectedAccountsV4, ['connectedAccountsV4']);
  const connectedAccountGroupsV4 = useProfile((profile) => profile.connectedAccountGroupsV4, ['connectedAccountGroupsV4']);
  const { present } = useConnectedAccountIdentityPrivacy();
  const projectedConnectedServicesRegistry = useProjectedConnectedServicesRegistry();
  const localizePluginText = useProjectedPluginLocalizedTextResolver();
  const [open, setOpen] = React.useState(false);
  const [mutationOutcomeUnknown, setMutationOutcomeUnknown] = React.useState(false);
  const mountedRef = React.useRef(true);
  const mutationOperationRef = React.useRef(0);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      mutationOperationRef.current += 1;
    };
  }, []);
  const purpose = React.useMemo(() => Object.freeze({
    consumer: props.contribution,
    purpose: props.credentials.slot.purpose,
  }), [props.contribution, props.credentials.slot.purpose]);
  const resolution = React.useMemo(() => {
    try {
      return resolveAccountVoiceCredentialSourceSelection({
        settings,
        connectedPurposes,
        contribution: props.contribution,
        credentialSlotId: props.credentials.slot.id,
        purpose,
        machineId: null,
      });
    } catch {
      return null;
    }
  }, [props.contribution, props.credentials.slot.id, purpose, settings, connectedPurposes]);
  const connectedSources = React.useMemo(
    () => props.credentials.sources.flatMap((source) => (
      source.kind === 'connectedAccount'
        ? [Object.freeze({
            ...source,
            service: qualifyPluginContributionReferenceV1(
              source.service,
              props.contribution.pluginId,
            ),
          })]
        : []
    )),
    [props.contribution.pluginId, props.credentials.sources],
  );
  const declaredServices = React.useMemo(
    () => connectedSources.map((source) => source.service),
    [connectedSources],
  );
  const rows = React.useMemo<readonly SourceRow[]>(() => {
    const selectedSavedSecret = resolution?.savedSecret
      ? savedSecretCatalog.resolveReference(resolution.savedSecret.secretId)
      : null;
    const next: SourceRow[] = [{
      item: {
        id: 'none',
        title: tLoose('common.none'),
      },
      selection: NONE_SELECTION,
      usable: false,
    }];
    if (props.credentials.sources.some((source) => source.kind === 'savedSecret')) {
      next.push({
        item: {
          id: 'savedSecret',
          title: tLoose('settingsVoice.realtimeProviders.authentication.savedSecret.title'),
          subtitle: tLoose('settingsVoice.realtimeProviders.authentication.savedSecret.subtitle'),
        },
        selection: Object.freeze({ kind: 'savedSecret' }),
        usable: selectedSavedSecret?.status === 'ready',
      });
    }
    const accounts = connectedAccountsV4 ?? EMPTY_CONNECTED_ACCOUNTS;
    const groups = connectedAccountGroupsV4 ?? EMPTY_CONNECTED_ACCOUNT_GROUPS;
    const connectedServiceKeys = new Set(connectedSources.map((candidate) => serviceKey(candidate.service)));
    for (const account of accounts) {
      if (!connectedServiceKeys.has(serviceKey(account.ref.service))) continue;
      const target = Object.freeze({
        kind: 'account' as const,
        account: account.ref,
      });
      const usable = resolveVoiceConnectedAccountTargetEligibility({
        target,
        declaredServices,
        accounts,
        groups,
        resolveAuthentication: getConnectedAccountAuthentication,
      }) === 'usable';
      const presentation = presentQualifiedConnectedAccountTarget({
        target,
        presentIdentity: present,
        accounts,
        groups,
        labelsByKey,
        serviceTitle: resolveQualifiedConnectedServiceRegistryDisplayName(
          projectedConnectedServicesRegistry,
          account.ref.service,
          tLoose,
          localizePluginText,
        ),
      });
      next.push({
        item: {
          id: targetId(target),
          title: presentation.primaryLabel,
          ...(presentation.secondaryLabel ? { subtitle: presentation.secondaryLabel } : {}),
          accessibilityLabel: presentation.accessibilityLabel,
          disabled: !usable,
        },
        selection: Object.freeze({ kind: 'connectedAccount', target }),
        usable,
      });
    }
    for (const group of groups) {
      if (!connectedServiceKeys.has(serviceKey(group.ref.service))) continue;
      const target = Object.freeze({
        kind: 'group' as const,
        service: group.ref.service,
        groupId: group.ref.groupId,
      });
      const usable = resolveVoiceConnectedAccountTargetEligibility({
        target,
        declaredServices,
        accounts,
        groups,
        resolveAuthentication: getConnectedAccountAuthentication,
      }) === 'usable';
      const presentation = presentQualifiedConnectedAccountTarget({
        target,
        presentIdentity: present,
        accounts,
        groups,
        labelsByKey,
        serviceTitle: resolveQualifiedConnectedServiceRegistryDisplayName(
          projectedConnectedServicesRegistry,
          group.ref.service,
          tLoose,
          localizePluginText,
        ),
      });
      next.push({
        item: {
          id: targetId(target),
          title: presentation.primaryLabel,
          ...(presentation.secondaryLabel ? { subtitle: presentation.secondaryLabel } : {}),
          accessibilityLabel: presentation.accessibilityLabel,
          disabled: !usable,
        },
        selection: Object.freeze({ kind: 'connectedAccount', target }),
        usable,
      });
    }
    const selected = resolution?.selection;
    if (selected?.kind === 'connectedAccount' && !next.some((row) => row.item.id === targetId(selected.target))) {
      next.push({
        item: {
          id: targetId(selected.target),
          title: tLoose('common.unavailable'),
          disabled: true,
        },
        selection: selected,
        usable: false,
      });
    }
    return Object.freeze(next);
  }, [
    connectedSources,
    declaredServices,
    localizePluginText,
    connectedAccountGroupsV4,
    connectedAccountsV4,
    present,
    projectedConnectedServicesRegistry,
    props.credentials.sources,
    resolution,
    savedSecretCatalog.resolveReference,
    labelsByKey,
  ]);
  const selected = resolution?.selection ?? NONE_SELECTION;
  // A null resolution means the stored selection could not be read, not that
  // the user selected nothing. Selecting `none` as current would present the
  // "—" row as an explicit choice and hide that the snapshot is unresolved;
  // re-picking a source here is the repair, so every row stays selectable.
  const selectedId = resolution ? selectionId(selected) : '';
  const selectedRow = rows.find((row) => row.item.id === selectedId) ?? null;
  const selectedSavedSecret = resolution?.savedSecret
    ? savedSecretCatalog.resolveReference(resolution.savedSecret.secretId)
    : null;
  const status = React.useMemo<VoiceCredentialSourceFieldStatus>(() => Object.freeze({
    selection: selected,
    usable: selected.kind === 'savedSecret'
      ? selectedSavedSecret?.status === 'ready'
      : selectedRow?.usable === true,
  }), [selected, selectedRow?.usable, selectedSavedSecret?.status]);
  React.useEffect(() => {
    props.onStatusChanged?.(status);
  }, [props.onStatusChanged, status]);

  return <DropdownMenu
    testID={`voice-credential-source-${props.credentials.slot.id}`}
    open={open}
    onOpenChange={setOpen}
    variant="selectable"
    search={rows.length > 8}
    selectedId={selectedId}
    showCategoryTitles={false}
    matchTriggerWidth
    connectToTrigger
    rowKind="item"
    popoverBoundaryRef={props.popoverBoundaryRef}
    itemTrigger={{
      title: tLoose('settingsVoice.realtimeProviders.authentication.title'),
      subtitle: mutationOutcomeUnknown
        ? tLoose('settingsProviders.errors.mutationOutcomeUnknownDescription')
        : tLoose('settingsVoice.realtimeProviders.authentication.subtitle'),
      showSelectedSubtitle: false,
      detailFormatter: () => resolution
        ? selectedRow?.item.title ?? tLoose('common.none')
        : tLoose('common.unavailable'),
    }}
    items={rows.map((row) => row.item)}
    onSelect={(id) => {
      setOpen(false);
      const current = storage.getState();
      const settingsVersion = areAccountSettingsScopesEqual(expectedSettingsScope, current.settingsScope)
        ? current.settingsVersion : null;
      const row = rows.find((candidate) => candidate.item.id === id);
      if (!row
        || row.item.disabled
        || selectionId(row.selection) === selectedId
        || props.isCurrent?.() === false
        || settingsVersion === null) return;
      const operation = mutationOperationRef.current + 1;
      mutationOperationRef.current = operation;
      setMutationOutcomeUnknown(false);
      const anchor = voiceCredentialSettingAnchor(props.contribution, props.declaration, 'credentialSource');
      if (!anchor) return;
      const mutation = sourceAction.execute('settings.invoke', { anchor, input: {
        kind: 'voice_credential_source', credentialSlotId: props.credentials.slot.id,
        selection: row.selection, expectedSettingsVersion: settingsVersion,
      } }, { retainInvocation: true, isPluginSettingsIntentCurrent: props.isCurrent }).then(result => {
        if (!result.ok) {
          presentActionTurnedOffNoticeIfOff(result, 'settings.invoke');
          return result;
        }
        return SettingsDeclarationActionOutputSchemasV1['settings.invoke'].parse(result.result).value;
      });
      fireAndForget(mutation.then((result) => {
        if (
          result && typeof result === 'object' && 'status' in result
          && mountedRef.current
          && mutationOperationRef.current === operation
          && props.isCurrent?.() !== false
        ) {
          if (result.status === 'outcomeUnknown') {
            // The readback snapshot stays visible while the outcome is uncertain.
            setMutationOutcomeUnknown(true);
          } else if (result.status === 'conflict') {
            presentSettingWriteFailure({ errorCode: 'account_settings_mutation_conflict' }, 'settings.invoke');
          }
        }
        return result;
      }), { tag: `VoiceCredentialSourceField.${props.contribution.pluginId}.${props.contribution.localId}` });
    }}
  />;
}
