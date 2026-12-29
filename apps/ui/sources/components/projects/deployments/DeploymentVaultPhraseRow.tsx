import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { DeploymentBackupConfigurationV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentVaultRecoveryResultV1 } from '@happier-dev/protocol/deployments/deploymentVaultRecoveryV1';
import { isBackupVaultDestinationRefV1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';

import { SecretKeyBackupModal } from '@/components/account/SecretKeyBackupModal';
import { Item } from '@/components/ui/lists/Item';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { requestVaultRecovery } from '@/sync/ops/actions/requestVaultRecovery';
import { t } from '@/text';
import type { DeploymentBackupFacts } from './useDeploymentBackupFacts';

const EXPORT_COMMAND = 'happier auth vault-recovery export';
type VaultStatus = Extract<DeploymentVaultRecoveryResultV1, { kind: 'status' }>;

type Props = Readonly<{
  configuration: DeploymentBackupConfigurationV1;
  /** The Machine that makes the backups and holds their key. */
  machineId: string | undefined;
  machineName: string;
  lifetime: ServerAccountScopeLifetime | null | undefined;
  /** Where the page reads them: the first backup makes the key, so its result asks again. */
  facts?: DeploymentBackupFacts | null;
  presented: boolean;
  testID: string;
}>;

/** Happier Vault's one reminder: its backups open only with a phrase this computer holds, until the person saved it. */
export function DeploymentVaultPhraseRow(props: Props) {
  const { lifetime, machineId } = props;
  if (!lifetime || !machineId || !isBackupVaultDestinationRefV1(props.configuration.destinationRef)) return null;
  return <VaultPhraseRow {...props} lifetime={lifetime} machineId={machineId} />;
}

function VaultPhraseRow(props: Props & Readonly<{ lifetime: ServerAccountScopeLifetime; machineId: string }>) {
  const { theme } = useUnistyles();
  const { facts, lifetime, machineId, machineName } = props;
  const [read, setRead] = React.useState<Readonly<{
    lifetime: ServerAccountScopeLifetime;
    machineId: string;
    result: VaultStatus | { kind: 'unavailable'; retry: () => void };
  }> | null>(null);
  const status = read?.lifetime === lifetime && read.machineId === machineId ? read.result : null;
  const [opening, setOpening] = React.useState(false);
  const reads = props.presented && facts?.status !== 'loading';
  const history = facts?.status === 'ready' ? facts.history : null;
  const lastBackup = history && !('audience' in history) ? history.lastSuccessfulBackup?.operationId : undefined;
  React.useEffect(() => {
    if (!reads) return;
    const abort = new AbortController();
    const settle = (result: DeploymentVaultRecoveryResultV1 | null) => {
      if (!abort.signal.aborted) {
        setRead({ lifetime, machineId, result: result?.kind === 'status' ? result : { kind: 'unavailable', retry } });
      }
    };
    const requestStatus = () => {
      void requestVaultRecovery({ lifetime, machineId, intent: 'status' }, abort.signal).then(settle, () => settle(null));
    };
    const retry = () => {
      if (abort.signal.aborted) return;
      setRead(null);
      requestStatus();
    };
    requestStatus();
    return () => { abort.abort(); };
  }, [lastBackup, lifetime, machineId, reads]);
  if (status?.kind === 'unavailable') {
    return <Item testID={`${props.testID}.vaultPhrase.unavailable`} mode="info" subtitleLines={0}
      title={t('projects.deployments.settingsSections.vaultPhraseTitle')}
      subtitle={t('projects.deployments.settingsSections.vaultPhraseFailed', { machine: machineName })}
      rightElement={<SectionActionButton testID={`${props.testID}.vaultPhrase.retry`} title={t('common.retry')} onPress={status.retry} />} />;
  }
  if (status?.phrase !== 'notSaved') return null;

  const failed = (result: DeploymentVaultRecoveryResultV1 | null) => Modal.alert(t('common.error'),
    // A computer whose first backup failed, or whose Vault another computer filled, holds nothing worth keeping.
    result?.kind === 'refused' && result.reason === 'phrase_unavailable'
      ? t('projects.deployments.settingsSections.vaultPhraseNoneOpens', { machine: machineName })
      : t('projects.deployments.settingsSections.vaultPhraseFailed', { machine: machineName }));
  const markSaved = async () => {
    const result = await requestVaultRecovery({ lifetime, machineId, intent: 'saved' }).catch(() => null);
    if (result?.kind === 'status') setRead({ lifetime, machineId, result });
    else failed(result);
  };
  const show = async () => {
    // The phrase goes straight into the dialog and lives there only; nothing here keeps it, and a failure never quotes it.
    setOpening(true);
    const result = await requestVaultRecovery({ lifetime, machineId, intent: 'show' }).catch(() => null);
    setOpening(false);
    if (result?.kind !== 'phrase' || !lifetime.isCurrent()) { failed(result); return; }
    Modal.show({ component: SecretKeyBackupModal, props: { secret: result.phrase, onSaved: markSaved, wording: {
      title: t('projects.deployments.settingsSections.vaultPhraseTitle'),
      description: t('projects.deployments.settingsSections.vaultPhraseSave'),
      download: t('projects.deployments.settingsSections.vaultPhraseDownload'),
      copyFailed: t('projects.deployments.settingsSections.vaultPhraseCopyFailed'),
      fileName: 'happier-vault-recovery-phrase.txt',
    } } });
  };
  const warning = t('projects.deployments.settingsSections.vaultPhraseWarning');
  return <>
    <Item testID={`${props.testID}.vaultPhrase`} mode="info" subtitleLines={0}
      title={t('projects.deployments.settingsSections.vaultPhraseTitle')}
      subtitle={status.showable ? warning
        : `${warning} ${t('projects.deployments.settingsSections.vaultPhraseElsewhere', { machine: machineName })}`}
      subtitleLeading={<StatusDot size={6} color={theme.colors.state.warning.foreground} />}
      rightElement={status.showable ? <SectionActionButton testID={`${props.testID}.vaultPhrase.export`}
        title={t('projects.deployments.settingsSections.vaultPhraseExport')} loading={opening} disabled={opening}
        onPress={() => { void show(); }} /> : undefined} />
    {status.showable ? null : <Item testID={`${props.testID}.vaultPhrase.command`} title={EXPORT_COMMAND} copy={EXPORT_COMMAND} />}
  </>;
}
