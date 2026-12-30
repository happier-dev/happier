import * as React from 'react';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import {
    readConnectedAccountBrokerReturn,
    subscribeToConnectedAccountBrokerReturn,
} from '@/sync/ops/connectedAccounts/connectedAccountOAuthCallback';
import type { GitHubAppBrokerManifestAttempt } from '@/sync/ops/github/githubBrokerAdministration';
import { t } from '@/text';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

/**
 * One App being created on GitHub. The attempt lives only here, so the page stays open until GitHub
 * sends the person back. A browser that can't open the App shows the address to paste here.
 */
export const GitHubAppSetupReturnRows = React.memo(function GitHubAppSetupReturnRows(props: Readonly<{
    attempt: GitHubAppBrokerManifestAttempt;
    finishing: boolean;
    onOpenFailed: () => void;
    onReturn: (url: string) => void;
    onStartAgain: () => void;
}>) {
    const { attempt, onReturn, onOpenFailed } = props;
    const [address, setAddress] = React.useState('');
    React.useEffect(
        () => subscribeToConnectedAccountBrokerReturn(attempt.returnUrl, attempt.entryDigest, onReturn),
        [attempt, onReturn],
    );
    const enterAddress = (value: string) => {
        setAddress(value);
        if (readConnectedAccountBrokerReturn(value, attempt.returnUrl, attempt.entryDigest)) onReturn(value.trim());
    };
    return (
        <>
            <Item
                testID="github-manifest-open"
                title={t('identityAdministration.githubOpenAgain')}
                subtitle={t('identityAdministration.githubOpenAgainHint')}
                loading={props.finishing}
                disabled={props.finishing}
                onPress={() => void openExternalUrl(attempt.startUrl).then(opened => { if (!opened) onOpenFailed(); })}
                showChevron={false}
            />
            <Item
                testID="github-manifest-return"
                title={t('connectedServices.oauthPaste.pasteRedirectUrl')}
                accessoryLayout="adaptive"
                showChevron={false}
                rightElement={<FieldTextInput testID="github-manifest-return-address" accessibilityLabel={t('connectedServices.oauthPaste.pasteRedirectUrl')} value={address} editable={!props.finishing} autoCapitalize="none" onChangeText={enterAddress} />}
            />
            <Item
                testID="github-manifest-start-again"
                title={t('identityAdministration.githubStartAgain')}
                disabled={props.finishing}
                onPress={props.onStartAgain}
                showChevron={false}
            />
        </>
    );
});
