import * as React from 'react';
import { listBundledBotTemplates } from '@happier-dev/plugins-bot-templates/catalog';
import type { BotTemplateReleaseSourceV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { t } from '@/text';
import type { DirectoryRow } from './StoreKindPage';
import { StoreFromHappierSection } from './StoreFromHappierSection';
import { matchesStoreShelfQuery } from './storeFromHappierRows';

const TEMPLATES = listBundledBotTemplates();

/** The Happier templates that ship with the app, narrowed by a search's words (Store › Bots and New bot alike). */
export function useBundledBotTemplates(query: string) {
    return React.useMemo(() => TEMPLATES.filter(({ identity, row }) =>
        matchesStoreShelfQuery(query, identity.name, identity.description, row.title, row.line)), [query]);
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
export type BundledBotTemplate = ReturnType<typeof listBundledBotTemplates>[number];

export function BundledBotTemplateSection({ query, presented, open, markSize }: Readonly<{
    query: string; presented: boolean; markSize: number;
    open: (source: BotTemplateReleaseSourceV1) => void;
}>) {
    const templates = useBundledBotTemplates(query);
    const rows = React.useMemo((): readonly DirectoryRow[] => {
        return templates.map(({ source, identity, content }) => {
            const select = () => open(source);
            return { key: source.contributionId, title: identity.name, description: identity.description, group: 'bundled',
                mark: <SessionBotFace facts={{ seed: source.contributionId, face: identity.face ?? null }}
                    size={markSize} motion={false} visible={presented} />,
                facts: { extra: describeBundledTemplate(content) }, open: select, add: select, addLabel: t('botTemplateRecipient.makeOwn') };
        });
    }, [templates, open, presented, markSize]);
    return <StoreFromHappierSection kind="bot" rows={rows} query={query} description={t('botTemplates.fromHappierDescription')} />;
}
