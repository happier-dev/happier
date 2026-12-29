import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';
import { ConnectedAccountActionApprovalNotice } from '../ConnectedAccountActionApprovalNotice';
import type { useHomeCloudConsent } from './useHomeCloudConsent';

export function HomeCloudConsentControl({ cloud, testID, approvalTestID, subtitle, waiting }: Readonly<{
    cloud: ReturnType<typeof useHomeCloudConsent>;
    testID: string;
    approvalTestID: string;
    subtitle: string;
    waiting?: string;
}>) {
    const cloudReadFailed = cloud.snapshot?.pins === null || cloud.mode.status === 'unavailable';
    const cloudGranted = cloud.canWithdraw;
    return (
        <ItemGroup>
            <Item
                testID={testID}
                title={t('connectedServicesSettings.homeCloudConsentTitle')}
                subtitle={cloudReadFailed || cloud.snapshot?.ambiguous ? t('common.unavailable') : subtitle}
                mode="info"
                showChevron={false}
                rightElement={cloudReadFailed ? (
                    <RoundButton size="small" display="secondary" title={t('common.retry')}
                        onPress={cloud.mode.status === 'unavailable' ? cloud.mode.retry : cloud.retry} />
                ) : cloud.canGrant || cloud.canWithdraw ? (
                    <RoundButton testID={`${testID}:${cloudGranted ? 'withdraw' : 'allow'}`}
                        size="small" display="secondary" loading={cloud.pending} disabled={cloud.pending}
                        title={t(cloudGranted ? 'connectedServicesSettings.homeCloudConsentWithdraw' : 'connectedServicesSettings.homeCloudConsentAllow')}
                        onPress={() => { void cloud.change(cloudGranted ? 'withdraw' : 'grant'); }} />
                ) : undefined}
                rightElementOutsidePressable
            />
            {waiting ? <Item testID={`${testID}:waiting`} title={waiting} mode="info" showChevron={false} /> : null}
            <ConnectedAccountActionApprovalNotice execution={cloud.execution} testID={approvalTestID} />
        </ItemGroup>
    );
}
