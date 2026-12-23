import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { HAPPIER_TEAM_SHARING_TERMS_URL } from '@/constants/legalUrls';
import { t } from '@/text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

/**
 * The quiet line under the action that shares a credential with other people: sharing confirms the
 * provider's terms allow it, with the Terms' Teams section one press away. A notice, never a gate:
 * no checkbox and no extra click. It renders inside the form footnote, which owns its type and ink.
 */
export function TeamCredentialSharingTermsNote() {
    return (
        <>
            {`${t('teams.credentials.create.sharingTerms')} `}
            <Text
                style={styles.link}
                accessibilityRole="link"
                onPress={() => void requestOpenExternalUrl(HAPPIER_TEAM_SHARING_TERMS_URL)}
                testID="team-credential-create-sharing-terms-link"
            >
                {t('teams.credentials.create.sharingTermsLink')}
            </Text>
        </>
    );
}

const styles = StyleSheet.create(() => ({
    link: {
        textDecorationLine: 'underline',
    },
}));
