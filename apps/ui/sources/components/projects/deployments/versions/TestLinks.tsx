import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import type { IconName } from '@/components/ui/icons/iconRegistry.generated';
import { t } from '@/text';

import type { DeploymentTestLink } from './useDeploymentTestLinks';

const ICONS = { session: 'chat-circle', pullRequest: 'git-pull-request', release: 'rocket-launch' } as const satisfies Record<Exclude<DeploymentTestLink['kind'], 'design'>, IconName>;

const WORDS = { session: 'visitorVersions.linkSession', pullRequest: 'visitorVersions.linkPullRequest', release: 'visitorVersions.linkRelease' } as const;

/** Where a test is being made: the Session that builds it, its pull request and its release, one line under the title. */
export const TestLinks = React.memo(function TestLinks({ links }: Readonly<{ links: readonly DeploymentTestLink[] }>) {
    const shown = links.filter((link) => link.kind !== 'design');
    if (shown.length === 0) return null;
    return (
        <View testID="visitor-links" style={styles.links}>
            {shown.map((link) => (
                <TextLinkButton key={`${link.kind}:${link.id}`} testID={`visitor-links.${link.kind}`} size="body" icon={ICONS[link.kind]}
                    label={t(WORDS[link.kind])} {...(link.kind === 'pullRequest' ? { trailingIcon: 'arrow-up-right' as const } : {})} onPress={link.open} />
            ))}
        </View>
    );
});

/** The design one version was built from. */
export const VersionDesignLink = React.memo(function VersionDesignLink({ links, versionId, short = false }: Readonly<{
    links: readonly DeploymentTestLink[];
    versionId: string;
    /** One word, for a lane too narrow for the sentence; it is still spoken whole. */
    short?: boolean;
}>) {
    const link = links.find((candidate) => candidate.kind === 'design' && candidate.versionId === versionId);
    if (link?.kind !== 'design') return null;
    return <TextLinkButton testID={`visitor-links.design.${versionId}`} size="body" icon="palette"
        label={short ? t('artifacts.browser.kindOne.design') : t('visitorVersions.openDesign')} accessibilityLabel={t('visitorVersions.openDesign')} onPress={link.open} />;
});

const styles = StyleSheet.create((theme) => ({
    links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s20, rowGap: theme.space.s8 },
}));
