import { ACCOUNT_ENCRYPTION_OPT_OUT_UNAVAILABLE } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { ACCOUNT_SETTINGS } from '@/components/settings/account/accountSettings';
import { CloudComputerFilesGroup, CloudComputerFilesHint, CloudComputerOffRow, WorkspaceDownloadRow, describeDownloadHold, readDownloadStanding } from '@/components/settings/account/CloudComputerFilesBeforeDelete';
import { confirmActionReview } from '@/components/approvals/ActionConfirmationReview';
import { cloudComputersBeforeEncryptionRows, confirmCloudComputersDelete, confirmEncryptionSwitch } from '@/components/settings/account/useCloudComputersBeforeEncryption';
import { SettingRow } from '@/components/settings/shell/SettingRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { WorkspaceDownloadState } from '@/hooks/workspaces/transfers/useWorkspaceFileTransfers';
import { Switch } from '@/components/ui/forms/Switch';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { t } from '@/text';

const NAMED = [{ name: 'Build box', size: 'standard' }, { name: 'Docs preview', size: 'small' }] as const;
const COMPUTERS = [{ id: 'build', name: 'Build box' }, { id: 'docs', name: 'Docs preview' }];
const WORKING_SESSIONS = ['Build release', 'Update documentation'] as const;
const LONG_NAME = 'Café 🚲 自転車 field-guide-with-a-very-long-workspace-name-that-does-not-fit';

/** The files part of the question in the states a real computer brings it to; no computer is asked for anything here. */
const DOWNLOAD_STATES = {
    before: { status: 'idle' },
    preparing: { status: 'downloading', name: '/home/happier/field-guide', downloadedBytes: 0, totalBytes: 0 },
    running: { status: 'downloading', name: 'field-guide.zip', downloadedBytes: 11_500_000, totalBytes: 31_000_000 },
    done: { status: 'done', name: 'field-guide.zip', totalBytes: 31_000_000, completion: 'confirmed' },
    check: { status: 'done', name: 'field-guide.zip', totalBytes: 31_000_000, completion: 'unobservable' },
    failed: { status: 'error', error: '', reason: 'tooLarge' },
} as const satisfies Record<string, WorkspaceDownloadState>;

function QuestionFiles(props: Readonly<{ state: WorkspaceDownloadState; onHold: (reason: string | null) => void }>) {
    const { state, onHold } = props;
    React.useEffect(() => { onHold(describeDownloadHold([readDownloadStanding(state)])); }, [onHold, state]);
    const row = (path: string, name: string, shown: WorkspaceDownloadState) => <WorkspaceDownloadRow key={path} workspace={{ name, path }}
        machineName="Build box" state={shown} onDownload={() => {}} onCancel={() => {}} onSkip={() => {}} />;
    return <>
        <CloudComputerFilesGroup computer={NAMED[0]}>
            {row('/home/happier/field-guide', 'field-guide', state)}
            {row(`/home/happier/${LONG_NAME}`, LONG_NAME, DOWNLOAD_STATES.before)}
        </CloudComputerFilesGroup>
        <CloudComputerFilesGroup computer={NAMED[1]}>
            <CloudComputerOffRow action={{ label: t('managedMachines.actions.start'), onPress: () => {} }} />
        </CloudComputerFilesGroup>
        <CloudComputerFilesHint />
    </>;
}

function askWithDownload(state: WorkspaceDownloadState) {
    void confirmActionReview({
        actionId: 'settings.invoke', preview: undefined, summaryPlacement: 'host',
        actionArgs: { anchor: ACCOUNT_SETTINGS.settings.encryptionMode.anchor, input: { kind: 'account_encryption_mode_convert', toMode: 'e2ee' } },
        title: t('settingsAccount.encryptionCloudDeleteTitle'), summary: t('settingsAccount.encryptionCloudDeleteMessage'),
        confirmLabel: t('settingsAccount.encryptionCloudDeleteConfirm'), irreversible: false, destructive: true, serverId: null,
        renderDetails: onHold => <QuestionFiles state={state} onHold={onHold} />,
    });
}

/**
 * Dev-only: turning encryption on while the Home still has cloud computers of this Account. The questions and the rows are the
 * ones of the Encryption settings; no Account and no computer is touched. The button asks about one that appeared after the yes.
 */
export default function EncryptionCloudComputersDevScreen() {
    const { theme } = useUnistyles();
    const ask = () => { void confirmEncryptionSwitch({
        actionId: 'settings.invoke', context: { surface: 'ui' }, preview: { accountEncryptionNotice: ACCOUNT_ENCRYPTION_OPT_OUT_UNAVAILABLE },
        input: { anchor: ACCOUNT_SETTINGS.settings.encryptionMode.anchor, input: { kind: 'account_encryption_mode_convert', toMode: 'e2ee' } },
    }, NAMED, true, WORKING_SESSIONS, 0); };
    const group = (rows: React.ReactNode, saving = false) => (
        <ItemGroup title={t('terminal.encryption')}>
            <SettingRow
                testID={saving ? undefined : 'dev-ask-encryption'}
                setting={ACCOUNT_SETTINGS.settings.encryptionMode}
                detail={saving ? t('identityAdministration.saving') : undefined}
                loading={saving}
                rightElement={<Switch value={false} disabled={saving} onValueChange={ask} />}
                showChevron={false}
            />
            {rows}
            <SettingRow setting={ACCOUNT_SETTINGS.settings.requireE2ee} rightElement={<Switch value={false} disabled={saving} onValueChange={() => {}} />} showChevron={false} />
        </ItemGroup>
    );
    const warning = theme.colors.state.warning.foreground;
    return (
        <ItemList>
            {group(cloudComputersBeforeEncryptionRows({ kind: 'deleting', computers: COMPUTERS }, warning), true)}
            {group(cloudComputersBeforeEncryptionRows({ kind: 'problem', computers: [
                { id: 'build', name: 'Build box', problem: t('settingsAccount.encryptionCloudDeleteFailed') },
            ] }, warning))}
            <ItemGroup title={t('terminal.encryption')}>
                <SettingRow
                    setting={ACCOUNT_SETTINGS.settings.encryptionMode}
                    subtitle={t('settingsAccount.encryptionStaysOnHere')}
                    rightElement={<Switch value disabled onValueChange={() => {}} />}
                    showChevron={false}
                />
            </ItemGroup>
            <SectionButtonRow>
                <RoundButton testID="dev-ask-delete-cloud-computers" title={t('settingsAccount.encryptionCloudDeleteTitle')} onPress={() => { void confirmCloudComputersDelete([NAMED[1]], [WORKING_SESSIONS[1]], null); }} />
            </SectionButtonRow>
            <SectionButtonRow>
                {Object.entries(DOWNLOAD_STATES).map(([name, state]) => (
                    <RoundButton key={name} testID={`dev-ask-files-${name}`} display="secondary" title={name} onPress={() => askWithDownload(state)} />
                ))}
            </SectionButtonRow>
        </ItemList>
    );
}
