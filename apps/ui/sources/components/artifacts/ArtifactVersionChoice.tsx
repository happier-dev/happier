import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { readArtifactHistoryAuthorV1 } from '@happier-dev/protocol/artifacts/artifactSavedByV1';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useArtifactActionsClient, type ArtifactActionOutcome, type ArtifactHistoryRead } from './artifactActionsClient';
import { artifactRevisionFacts } from './artifactRevisionFacts';

/**
 * Which version of an opened result is on screen, in its head: choosing another shows that one in the same place
 * (lab agents-at-work, story 2 "Look at one"). Comparing and restoring stay in History. The only version is a plain fact.
 */
export function ArtifactVersionChoice(props: Readonly<{
    artifactId: string;
    bodyVersion: number;
    /** The newest version, when the caller knows it. */
    latestVersion?: number;
    /** The Home the result was read from, when it isn't the one the App is on. */
    home?: ServerAccountScope;
    onChoose: (bodyVersion: number) => void;
}>) {
    const { theme } = useUnistyles();
    const { artifactId, bodyVersion, latestVersion } = props;
    const client = useArtifactActionsClient(props.home);
    const [open, setOpen] = React.useState(false);
    const [read, setRead] = React.useState<ArtifactActionOutcome<ArtifactHistoryRead> | null>(null);
    React.useEffect(() => {
        if (!open || !client) return;
        let current = true;
        // Versions saved since the last look are listed too.
        void client.listRevisions(artifactId).then(outcome => { if (current) setRead(outcome); });
        return () => { current = false; };
    }, [artifactId, client, open]);
    const newest = read?.ok ? read.value.currentRevision?.bodyVersion ?? latestVersion : latestVersion;
    const items = React.useMemo(() => {
        if (!read?.ok) return [];
        const writers = new Map(read.value.historyWriters?.map(writer => [writer.bodyVersion, writer]));
        const row = (version: number, subtitle: string) => ({
            id: String(version),
            testID: `artifact:version:${version}`,
            title: t('artifacts.browser.history.version', { n: version }),
            subtitle,
            checked: version === bodyVersion,
        });
        const kept = [...read.value.revisions].sort((left, right) => right.bodyVersion - left.bodyVersion);
        const current = t('artifacts.browser.history.current');
        const rows = kept.map(revision => {
            const saved = 'body' in revision ? revision : undefined;
            const facts = artifactRevisionFacts(revision.createdAt, readArtifactHistoryAuthorV1(writers.get(revision.bodyVersion), saved),
                saved?.provenance?.restoredFromBodyVersion, false, Date.now());
            return row(revision.bodyVersion, revision.bodyVersion === newest ? `${current} · ${facts}` : facts);
        });
        // A Home lists the versions it kept from before; the newest one is the document itself.
        return newest === undefined || kept.some(revision => revision.bodyVersion === newest) ? rows : [row(newest, current), ...rows];
    }, [bodyVersion, newest, read]);
    const label = t('artifacts.browser.history.version', { n: bodyVersion });
    if (latestVersion === 1) return <Text variant="meta" testID="artifact:version" style={{ color: theme.colors.text.secondary }}>{label}</Text>;
    return <DropdownMenu
        testID="artifact:version.menu"
        open={open}
        onOpenChange={setOpen}
        items={items}
        selectedId={String(bodyVersion)}
        emptyLabel={read === null ? t('common.loading') : read.ok ? t('artifacts.browser.history.empty') : t('artifacts.browser.history.loadFailed')}
        onSelect={id => { setOpen(false); if (Number(id) !== bodyVersion) props.onChoose(Number(id)); }}
        placement="bottom"
        popoverAnchorAlign="end"
        popoverAccessibilityLabel={t('artifacts.browser.history.versionsLabel')}
        popoverPhonePresentation="sheet"
        popoverPortalWebTarget="body"
        matchTriggerWidth={false}
        showCategoryTitles={false}
        trigger={({ toggle }) => <RoundButton testID="artifact:version" size="small" display="secondary" title={label} expanded={open}
            trailing={<Icon name="caret-down" size={12} color={theme.colors.text.secondary} />} onPress={toggle} />}
    />;
}
