import * as React from 'react';
import { listBundledBotTemplates } from '@happier-dev/plugins-bot-templates/catalog';
import type { BotTemplateReleaseSourceV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { t } from '@/text';
import { Directory, type DirectoryRow } from './StoreKindPage';
import { useStoreBotCardAnatomy } from './storeBotCardAnatomy';

const TEMPLATES = listBundledBotTemplates();

/** The ten Happier templates that ship with the app, narrowed by a search's words (Store › Bots and New bot alike). */
export function useBundledBotTemplates(query: string) {
    return React.useMemo(() => {
        const words = query.trim().toLocaleLowerCase().split(/\s+/);
        return TEMPLATES.filter(({ identity }) => {
            const description = `${identity.name} ${identity.description}`.toLocaleLowerCase();
            return words.every(word => description.includes(word));
        });
    }, [query]);
}

/**
 * What a card says under the job (lab session-orchestration G1): what the Bot needs, then whether its automation
 * arrives off. Two needs at most; the template page lists the rest.
 */
function describeBundledTemplate(content: BundledBotTemplate['content']): string[] {
    const needs = [...content.needs.connectedAccounts, ...content.needs.mcpServers, ...content.needs.channels ?? [], ...content.needs.software]
        .map(need => need.name);
    return [...needs.slice(0, 2), ...(content.pausedWorkflows?.length ? [t('botTemplates.automationOff')] : [])];
}
type BundledBotTemplate = ReturnType<typeof listBundledBotTemplates>[number];

export function BundledBotTemplateSection({ query, presented, open, minCardWidth, markSize }: Readonly<{
    query: string; presented: boolean; minCardWidth: number; markSize: number;
    open: (source: BotTemplateReleaseSourceV1) => void;
}>) {
    const templates = useBundledBotTemplates(query);
    const anatomy = useStoreBotCardAnatomy();
    const { theme } = useUnistyles();
    const rows = React.useMemo((): readonly DirectoryRow[] => {
        return templates.map(({ source, identity, content }) => {
            const select = () => open(source);
            return { key: source.contributionId, title: identity.name, description: identity.description, group: 'bundled',
                mark: <SessionBotFace facts={{ seed: source.contributionId, face: identity.face ?? null }}
                    size={markSize} motion={false} visible={presented} />,
                facts: { extra: describeBundledTemplate(content) }, open: select, add: select, addLabel: t('botTemplateRecipient.makeOwn') };
        });
    }, [templates, open, presented, markSize]);
    if (!rows.length) return null;
    const title = t('botTemplates.fromHappier');
    // Happier's own seal in the accent (lab G1), the count beside the title, and what these templates promise.
    return <>
        <ItemGroup surface="none" testID="store.kind.bot.bundled" title={title}
            titleLeading={<Icon name="seal-check" color={theme.colors.accent.blue} />}
            titleAccessory={<Text variant="meta" emphasis="medium" style={styles.count}>{rows.length}</Text>}
            description={t('botTemplates.fromHappierDescription')}>{null}</ItemGroup>
        <Directory kind="bot" label={title} rows={rows} groups={[]} presentation="grid" minCardWidth={minCardWidth}
            anatomy={anatomy} list={{ loading: false, hasNextPage: false }} query={query} sourceTitle={null} />
    </>;
}

const styles = StyleSheet.create((theme) => ({
    count: { color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'] },
}));
