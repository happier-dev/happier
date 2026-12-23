import type { Wave2CommunityArtifactKindV1 } from '@happier-dev/protocol/registries';
import { t } from '@/text';
import { STORE_KIND_ORDER, type StoreKind } from './storeKinds';

const WAVE2_KIND_WORDS: Readonly<Record<Exclude<Wave2CommunityArtifactKindV1, 'crew'>, string>> = {
    botTemplate: 'Bot template',
    prompt: 'Prompt',
    promptBundle: 'Prompt bundle',
    role: 'Role',
    launchProfile: 'Launch profile',
    board: 'Board',
    widget: 'Widget',
    approvalProfile: 'Approval profile',
    projectSetup: 'Project setup',
};

/** Plural section copy used by directories, Discover and filters. */
export function kindCopy(kind: StoreKind | 'bot'): Readonly<{ title: string; description: string; search: string }> {
    switch (kind) {
        case 'theme': return { title: t('themeStore.title'), description: t('themeStore.description'), search: t('themeStore.search') };
        case 'pet': return { title: t('settingsPets.title'), description: t('settingsPets.store.description'), search: t('settingsPets.store.search') };
        case 'bot': return { title: t('botTemplates.storeTitle'), description: t('botTemplates.storeDescription'), search: t('botTemplates.storeSearch') };
        case 'app': return { title: t('capabilities.store.kinds.app.title'), description: t('capabilities.store.kinds.app.description'), search: t('capabilities.store.kinds.app.search') };
        case 'designSystem': return { title: t('capabilities.store.kinds.designSystem.title'), description: t('capabilities.store.kinds.designSystem.description'), search: t('capabilities.store.kinds.designSystem.search') };
        case 'designTemplate': return { title: t('capabilities.store.kinds.designTemplate.title'), description: t('capabilities.store.kinds.designTemplate.description'), search: t('capabilities.store.kinds.designTemplate.search') };
        case 'workflow': return { title: t('capabilities.store.kinds.workflow.title'), description: t('capabilities.store.kinds.workflow.description'), search: t('capabilities.store.kinds.workflow.search') };
        case 'asset': return { title: t('capabilities.store.kinds.asset.title'), description: t('capabilities.store.kinds.asset.description'), search: t('capabilities.store.kinds.asset.search') };
        case 'crew': return { title: t('crews.title'), description: t('crews.homeDescription'), search: t('crews.searchPlaceholder') };
        case 'starter': return { title: t('capabilities.store.kinds.starter.title'), description: t('capabilities.store.kinds.starter.description'), search: t('capabilities.store.kinds.starter.search') };
        case 'browserExtension': return { title: t('capabilities.store.kinds.browserExtension.title'), description: t('capabilities.store.kinds.browserExtension.description'), search: t('capabilities.store.kinds.browserExtension.search') };
        case 'software': return { title: t('capabilities.store.kinds.software.title'), description: t('capabilities.store.softwarePage.description'), search: t('capabilities.store.softwarePage.search') };
        case 'mcpServer': return { title: t('capabilities.store.kinds.mcpServer.title'), description: t('capabilities.store.kinds.mcpServer.description'), search: t('capabilities.store.kinds.mcpServer.search') };
        case 'skill': return { title: t('capabilities.store.kinds.skill.title'), description: t('capabilities.store.kinds.skill.description'), search: t('capabilities.store.kinds.skill.search') };
        case 'agent': return { title: t('capabilities.store.kinds.agent.title'), description: t('capabilities.store.kinds.agent.description'), search: t('capabilities.store.kinds.agent.search') };
        case 'provider': return { title: t('capabilities.store.kinds.provider.title'), description: t('capabilities.store.kinds.provider.description'), search: t('capabilities.store.kinds.provider.search') };
        case 'plugin': return { title: t('capabilities.store.kinds.plugin.title'), description: t('capabilities.store.kinds.plugin.description'), search: t('capabilities.store.kinds.plugin.search') };
    }
}

/** The kind of an individual listing, such as “MCP server”. */
export function storeKindWord(kind: StoreKind | Wave2CommunityArtifactKindV1): string {
    if (kind === 'crew') return t('crews.crew');
    if (kind in WAVE2_KIND_WORDS) return WAVE2_KIND_WORDS[kind as Exclude<Wave2CommunityArtifactKindV1, 'crew'>];
    if (kind === 'designTemplate' || kind === 'workflow') return t(`capabilities.store.community.mine.kinds.${kind}`);
    if (kind === 'theme') return t('settingsAppearance.theme');
    if (kind === 'pet') return t('settingsPets.store.kicker');
    return t(`capabilities.store.kindWord.${kind}`);
}

/** A listing's kind word from its Registry kind, or the kind itself where the Store names no such kind. */
export function storeListingKindWord(kind: string): string {
    const storeKind = STORE_KIND_ORDER.find((candidate) => candidate === kind);
    return storeKind ? storeKindWord(storeKind) : kind;
}
