import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import type { AccountApiTokenSummaryV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';

import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { ApiTokenGrantComputerReach } from '../grant/apiTokenGrantComputerReach';

/** Only a root assistant connection can carry encrypted-content consent. */
export function readEncryptedContentConsentConnection(
    token: Pick<AccountApiTokenSummaryV1, 'grant' | 'parentTokenId' | 'embedConfig'>,
) {
    return token.parentTokenId === null && token.embedConfig === null ? token.grant.oauth : undefined;
}

/** Who runs the server the content passes through, read from the connection's own address. */
function operatorSentence(resource: string): string {
    let url: URL;
    try {
        url = new URL(resource);
    } catch {
        return '';
    }
    if (isHappierCloudServerUrl(url.origin)) return t('settingsApiTokens.encryptedContentConsent.operatorHappier');
    // A long host may break after any of its separators rather than overflow a phone row.
    return t('settingsApiTokens.encryptedContentConsent.operatorHost', { host: url.host.replace(/([.\-:])/g, '$1​') });
}

export type EncryptedContentRowProps = Readonly<{
    /** What the row shows: the draft's choice on consent, and in Manage only what the Home recorded. */
    value: boolean;
    onValueChange: (next: boolean) => void;
    /** The connection's MCP address (`grant.oauth.resource`, or the consent request's resource). */
    resource: string;
    /** The Home's label inside a sentence ("this Home" when unnamed). */
    home: string;
    /**
     * `manage` leads an off row with the refusal (the row is the consent for an older connection). `consent` always
     * explains what turning it on does: connecting with it off works.
     */
    presentation: 'consent' | 'manage';
    /**
     * Whether the connection's access lets it run commands or read files on the person's computer (the grant owner's
     * fact). The row then says what that reaches there, on or off: this switch doesn't govern it (owner decision 14 December).
     */
    computerReach: ApiTokenGrantComputerReach;
    /** A change is being saved: the switch waits. */
    pending?: boolean;
    /** The host's last save refusal or uncertain outcome, translated for the row. */
    failureMessage?: string;
    recoveryMessage?: string;
    disabled?: boolean;
    /**
     * Whether the row announces its changed statement (default true). A host that already announces the change itself
     * (the consent sheet's summary beside Connect) turns it off, so a screen reader hears it once.
     */
    announceChange?: boolean;
    testID?: string;
}>;

/**
 * Allow encrypted content (lab mcp-connect-1212 r5b, final copy): one switch with the whole statement as its
 * description, shared by the consent sheet (a draft its Connect sends) and Manage (saved at once). It holds no state.
 */
export const EncryptedContentRow = React.memo(function EncryptedContentRow(props: EncryptedContentRowProps) {
    const testID = props.testID ?? 'encrypted-content';
    const title = t('settingsApiTokens.encryptedContentConsent.title');
    const lead = props.presentation === 'manage' && !props.value
        ? t('settingsApiTokens.encryptedContentConsent.refusedBody', { home: props.home })
        : t('settingsApiTokens.encryptedContentConsent.body', { home: props.home });
    const reach = props.computerReach === 'reaches' ? t('settingsApiTokens.encryptedContentConsent.reachesComputer')
        : props.computerReach === 'unknown' ? t('settingsApiTokens.encryptedContentConsent.mayReachComputer') : '';
    const description = [lead, operatorSentence(props.resource), t('settingsApiTokens.encryptedContentConsent.computer'), reach, props.recoveryMessage]
        .filter(Boolean).join(' ');
    return (
        <Item
            testID={testID}
            title={title}
            subtitle={description}
            subtitleLines={0}
            subtitleAccessory={props.failureMessage ? (
                <Text testID={`${testID}:failed`} accessibilityLiveRegion="assertive" style={styles.failed}>
                    {props.failureMessage}
                </Text>
            ) : null}
            // The statement changes with the switch; a screen reader hears it.
            accessibilityLiveRegion={props.announceChange === false ? 'none' : 'polite'}
            showChevron={false}
            rightElement={(
                <Switch
                    testID={`${testID}:switch`}
                    accessibilityLabel={title}
                    value={props.value}
                    disabled={props.disabled === true || props.pending === true}
                    onValueChange={props.onValueChange}
                />
            )}
        />
    );
});

const styles = StyleSheet.create((theme) => ({
    failed: {
        ...Typography.variant('meta'),
        color: theme.colors.state.danger.textForeground,
        marginTop: theme.space.s4,
    },
}));
