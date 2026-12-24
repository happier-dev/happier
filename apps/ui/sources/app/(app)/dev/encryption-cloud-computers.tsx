import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { ACCOUNT_SETTINGS } from '@/components/settings/account/accountSettings';
import { cloudComputersBeforeEncryptionRows, confirmCloudComputersDelete } from '@/components/settings/account/useCloudComputersBeforeEncryption';
import { SettingRow } from '@/components/settings/shell/SettingRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Switch } from '@/components/ui/forms/Switch';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { t } from '@/text';

const COMPUTERS = [{ id: 'build', name: 'Build box' }, { id: 'docs', name: 'Docs preview' }];

/**
 * Dev-only: turning encryption on while the Home still has cloud computers of this Account. The question and the rows are the
 * ones of the Encryption settings; no Account and no computer is touched.
 */
export default function EncryptionCloudComputersDevScreen() {
    const { theme } = useUnistyles();
    const ask = () => { void confirmCloudComputersDelete([{ name: 'Build box', size: 'standard' }, { name: 'Docs preview', size: 'small' }]); };
    const group = (rows: React.ReactNode, saving = false) => (
        <ItemGroup title={t('terminal.encryption')}>
            <SettingRow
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
            <SectionButtonRow>
                <RoundButton testID="dev-ask-delete-cloud-computers" title={t('settingsAccount.encryptionCloudDeleteTitle')} onPress={ask} />
            </SectionButtonRow>
        </ItemList>
    );
}
