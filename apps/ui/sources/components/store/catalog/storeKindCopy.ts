import { isWave2CommunityArtifactKindV1, WAVE2_COMMUNITY_ARTIFACT_KINDS_V1, type Wave2CommunityArtifactKindV1 } from '@happier-dev/protocol/registries';
import { REGISTRY_KIND_WORDS_EN } from '@happier-dev/protocol/registries/registryKindCopy';
import { t } from '@/text';
import { isStoreLibraryKind, STORE_KIND_ORDER, type StoreKind } from './storeKinds';

/** Plural section copy used by directories, Discover and filters. */
export function kindCopy(kind: StoreKind | 'bot'): Readonly<{ title: string; description: string; search: string }> {
    switch (kind) {
        case 'theme': return { title: t('themeStore.title'), description: t('themeStore.description'), search: t('themeStore.search') };
        case 'pet': return { title: t('settingsPets.title'), description: t('settingsPets.store.description'), search: t('settingsPets.store.search') };
        case 'botTemplate': case 'bot': return { title: t('botTemplates.storeTitle'), description: t('botTemplates.storeDescription'), search: t('botTemplates.storeSearch') };
        case 'app': return { title: t('capabilities.store.kinds.app.title'), description: t('capabilities.store.kinds.app.description'), search: t('capabilities.store.kinds.app.search') };
        case 'designSystem': return { title: t('capabilities.store.kinds.designSystem.title'), description: t('capabilities.store.kinds.designSystem.description'), search: t('capabilities.store.kinds.designSystem.search') };
        case 'designTemplate': return { title: t('capabilities.store.kinds.designTemplate.title'), description: t('capabilities.store.kinds.designTemplate.description'), search: t('capabilities.store.kinds.designTemplate.search') };
        case 'workflow': return { title: t('capabilities.store.kinds.workflow.title'), description: t('capabilities.store.kinds.workflow.description'), search: t('capabilities.store.kinds.workflow.search') };
        case 'asset': return { title: t('capabilities.store.kinds.asset.title'), description: t('capabilities.store.kinds.asset.description'), search: t('capabilities.store.kinds.asset.search') };
        case 'crew': return { title: t('crews.title'), description: t('crews.homeDescription'), search: t('crews.searchPlaceholder') };
        case 'prompt': case 'promptBundle': case 'role': case 'launchProfile': case 'approvalProfile': case 'board': case 'widget': case 'projectSetup':
            return { title: t(`capabilities.store.kinds.${kind}.title`), description: t(`capabilities.store.kinds.${kind}.description`), search: t(`capabilities.store.kinds.${kind}.search`) };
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
    if (kind === 'botTemplate') return REGISTRY_KIND_WORDS_EN.botTemplate;
    if (isStoreLibraryKind(kind)) return t(`capabilities.store.kinds.${kind}.word`);
    if (kind === 'designTemplate' || kind === 'workflow') return t(`capabilities.store.community.mine.kinds.${kind}`);
    if (kind === 'theme') return t('settingsAppearance.theme');
    if (kind === 'pet') return t('settingsPets.store.kicker');
    return t(`capabilities.store.kindWord.${kind}`);
}

/** A listing's kind word from its Registry kind, or the kind itself where the Store names no such kind. */
export function storeListingKindWord(kind: string): string {
    if (isWave2CommunityArtifactKindV1(kind)) return storeKindWord(kind);
    const storeKind = STORE_KIND_ORDER.find((candidate) => candidate === kind);
    return storeKind ? storeKindWord(storeKind) : kind;
}

/** The categories a publisher files a listing under: the Store's own kinds, what most people publish first. */
const LEADING_CATEGORY_KINDS = ['designTemplate', 'designSystem', 'workflow', 'prompt', 'plugin', 'theme', 'asset'] as const;
export const STORE_LISTING_CATEGORY_KINDS = [
    ...LEADING_CATEGORY_KINDS,
    ...WAVE2_COMMUNITY_ARTIFACT_KINDS_V1.filter(kind => kind !== 'prompt'),
] as const;

/** What a listing stores for a category: its English kind word, the same in every publisher's language. */
export function storeListingCategoryValue(kind: (typeof STORE_LISTING_CATEGORY_KINDS)[number]): string {
    return REGISTRY_KIND_WORDS_EN[kind];
}

export function storeListingCategoryKind(value: string): (typeof STORE_LISTING_CATEGORY_KINDS)[number] | undefined {
    return STORE_LISTING_CATEGORY_KINDS.find(kind => storeListingCategoryValue(kind) === value);
}

/** A stored category as the person reads it: the Store's own name, or the publisher's words where it is none of them. */
export function storeListingCategoryLabel(value: string): string {
    const kind = storeListingCategoryKind(value);
    return kind ? kindCopy(kind).title : value;
}
