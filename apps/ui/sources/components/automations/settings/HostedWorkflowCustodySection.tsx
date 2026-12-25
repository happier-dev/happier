import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';

import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useSetting } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';

import { useHostedWorkflowCustody, type HostedWorkflowCustody } from './useHostedWorkflowCustody';

/**
 * Run settings › While you're away. Only an end-to-end encrypted Account has content its Home cannot
 * already read, so other Accounts see nothing here. The row is not a search declaration for that reason.
 */
export function HostedWorkflowCustodySection(props: Readonly<{ scope: ServerAccountScope }>): React.ReactElement | null {
    const encrypted = useAccountEncryptionMode() === 'e2ee';
    const homeServerUrl = getServerProfileById(props.scope.serverId)?.serverUrl ?? '';
    const custody = useHostedWorkflowCustody(encrypted ? props.scope : null, homeServerUrl);
    const brokerDigest = useSetting('hostedWorkflowCustodyBrokerDigest');
    return encrypted ? <HostedWorkflowCustodyGroup homeServerUrl={homeServerUrl} custody={custody} brokerDigest={brokerDigest} /> : null;
}

/** Short enough to read to the person who runs the Home. */
function formatKeyFingerprint(digest: string): string {
    return digest.replace(/^sha256:/u, '').slice(0, 16).replace(/(.{4})(?=.)/gu, '$1 ');
}

export function HostedWorkflowCustodyGroup(props: Readonly<{
    homeServerUrl: string;
    custody: HostedWorkflowCustody;
    /** The key a self-hosted Home's encrypted Workflows are sealed to, once this Account has seen it. */
    brokerDigest?: string | null;
}>): React.ReactElement {
    const { choice, saving, saveFailed, change, retry } = props.custody;
    const happier = isHappierCloudServerUrl(props.homeServerUrl);
    const title = t(happier ? 'workflows.triggers.custody.optIn.settingTitle' : 'workflows.triggers.custody.optIn.settingTitleHome');
    const description = choice === 'unreadable' || choice === 'unfinished' ? t(`workflows.triggers.custody.optIn.${choice}`)
        : t(happier ? 'workflows.triggers.custody.optIn.settingDescription' : 'workflows.triggers.custody.optIn.settingDescriptionHome');
    const subtitle = [description,
        ...(choice === 'on' && props.brokerDigest ? [t('workflows.triggers.custody.optIn.keyFingerprint', { fingerprint: formatKeyFingerprint(props.brokerDigest) })] : []),
        ...(saveFailed ? [t('workflows.triggers.custody.optIn.saveFailed')] : [])].join('\n');
    return (
        <ItemGroup title={t('workflows.triggers.custody.optIn.sectionTitle')}>
            <Item
                testID="automation-settings-hosted-workflows"
                title={title}
                subtitle={subtitle}
                subtitleLines={0}
                showChevron={false}
                accessoryLayout={choice === 'unfinished' ? 'adaptive' : undefined}
                rightElement={choice === 'loading' ? <ActivitySpinner size="small" />
                    : choice === 'unreadable' ? (
                        <RoundButton
                            testID="automation-settings-hosted-workflows-retry"
                            size="small"
                            display="secondary"
                            title={t('common.retry')}
                            onPress={retry}
                        />
                    ) : choice === 'unfinished' ? (
                        // Neither on nor off, so the person picks which one it becomes.
                        <View style={styles.choices}>
                            {([false, true] as const).map(enabled => (
                                <RoundButton
                                    key={String(enabled)}
                                    testID={`automation-settings-hosted-workflows-${enabled ? 'allow' : 'turn-off'}`}
                                    size="small"
                                    display="secondary"
                                    title={t(`workflows.triggers.custody.optIn.${enabled ? 'allow' : 'turnOff'}`)}
                                    disabled={saving}
                                    onPress={() => { void change(enabled); }}
                                />
                            ))}
                        </View>
                    ) : (
                        <Switch
                            testID="automation-settings-hosted-workflows-switch"
                            value={choice === 'on'}
                            onValueChange={enabled => { void change(enabled); }}
                            disabled={saving}
                            accessibilityLabel={title}
                        />
                    )}
            />
        </ItemGroup>
    );
}

const styles = StyleSheet.create((theme) => ({
    choices: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
}));
