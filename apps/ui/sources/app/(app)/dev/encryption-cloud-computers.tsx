import { ACCOUNT_ENCRYPTION_OPT_OUT_UNAVAILABLE } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { ACCOUNT_SETTINGS } from '@/components/settings/account/accountSettings';
import { cloudComputersBeforeEncryptionRows, confirmCloudComputersDelete, confirmEncryptionSwitch } from '@/components/settings/account/useCloudComputersBeforeEncryption';
import { SettingRow } from '@/components/settings/shell/SettingRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Switch } from '@/components/ui/forms/Switch';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { t } from '@/text';

const NAMED = [{ name: 'Build box', size: 'standard' }, { name: 'Docs preview', size: 'small' }] as const;
const COMPUTERS = [{ id: 'build', name: 'Build box' }, { id: 'docs', name: 'Docs preview' }];
const WORKING_SESSIONS = ['Build release', 'Update documentation'] as const;

/**
 * Dev-only: turning encryption on while the Home still has cloud computers of this Account. The questions and the rows are the
 * ones of the Encryption settings; no Account and no computer is touched. The button asks about one that appeared after the yes.
 */
export default function EncryptionCloudComputersDevScreen() {
    const { theme } = useUnistyles();
    const ask = () => { void confirmEncryptionSwitch({
        actionId: 'settings.invoke', context: { surface: 'ui' }, preview: { accountEncryptionNotice: ACCOUNT_ENCRYPTION_OPT_OUT_UNAVAILABLE },
        input: { anchor: ACCOUNT_SETTINGS.settings.encryptionMode.anchor, input: { kind: 'account_encryption_mode_convert', toMode: 'e2ee' } },
    }, NAMED, true, WORKING_SESSIONS); };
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
                <RoundButton testID="dev-ask-delete-cloud-computers" title={t('settingsAccount.encryptionCloudDeleteTitle')} onPress={() => { void confirmCloudComputersDelete([NAMED[1]], [WORKING_SESSIONS[1]]); }} />
            </SectionButtonRow>
        </ItemList>
    );
}
