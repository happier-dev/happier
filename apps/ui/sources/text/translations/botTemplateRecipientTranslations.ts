import type { SupportedLanguage } from '../_all';
import { botTemplateSetupTranslations } from './botTemplateSetupTranslations';

// Labels shared by the recipient summary, session details, and update review.
function copyUpdateEntry(reviewUpdates: string, updatesTitle: string, stopFollowing: string, available: string, review: string) {
    return {
        reviewUpdates,
        updatesTitle,
        stopFollowing,
        availableVersion: ({ version }: { version: string }) => available.replace('{version}', version),
        review,
    };
}

const botTemplateUpdateEntryTranslations = {
    en: copyUpdateEntry('Review updates', "What's new", 'Stop following', "v{version} available", "Review"),
    fr: copyUpdateEntry('Vérifier les mises à jour', 'Nouveautés', 'Ne plus suivre', "v{version} disponible", "Vérifier"),
    de: copyUpdateEntry('Updates prüfen', 'Was ist neu?', 'Nicht mehr folgen', "v{version} verfügbar", "Prüfen"),
    es: copyUpdateEntry('Revisar actualizaciones', 'Novedades', 'Dejar de seguir', "v{version} disponible", "Revisar"),
    it: copyUpdateEntry('Esamina aggiornamenti', 'Novità', 'Smetti di seguire', "v{version} disponibile", "Esamina"),
    pt: copyUpdateEntry('Rever atualizações', 'Novidades', 'Deixar de seguir', "v{version} disponível", "Rever"),
    ca: copyUpdateEntry('Revisa actualitzacions', 'Novetats', 'Deixa de seguir', "v{version} disponible", "Revisa"),
    ja: copyUpdateEntry('更新を確認', '新しい変更', 'フォローを停止', "v{version} が利用可能", "確認"),
    ru: copyUpdateEntry('Проверить обновления', 'Что нового', 'Перестать следить', "Доступна v{version}", "Проверить"),
    pl: copyUpdateEntry('Sprawdź aktualizacje', 'Co nowego', 'Przestań śledzić', "Dostępna v{version}", "Sprawdź"),
    'zh-Hans': copyUpdateEntry('查看更新', '新增内容', '停止关注', "v{version} 可用", "查看"),
    'zh-Hant': copyUpdateEntry('查看更新', '新增內容', '停止追蹤', "v{version} 可用", "查看"),
} satisfies Record<SupportedLanguage, ReturnType<typeof copyUpdateEntry>>;

export function copy(words: readonly string[], language: SupportedLanguage) {
    return {
        ...botTemplateUpdateEntryTranslations[language],
        ...botTemplateSetupTranslations[language],
        makeOwn: words[0]!, create: words[1]!, source: words[2]!,
        acceptedVersion: ({ version }: { version: string }) => words[3]!.replace('{version}', () => version),
        follow: words[4]!, independentCopy: words[5]!,
        memoryRules: words[6]!, skills: words[7]!, needs: words[8]!, required: words[9]!, optional: words[10]!,
        inputs: words[11]!, executable: words[12]!, binary: words[13]!, download: words[14]!,
        releaseChanged: words[15]!, copyIntro: words[16]!,
        conversations: 'External conversations',
        connectAfterCreation: 'Link a conversation after creating the Bot.',
        suggestedAutomations: 'Suggested automations',
        automationStartsOff: 'Turn it on in Info › Automations once it’s yours.',
        automationNeedsSource: ({ source }: { source: string }) => `Optional · Needs a linked ${source}`,
        memoryUpkeep: 'Weekly memory upkeep',
        usesMemoryUpkeepDefault: 'Starts according to your Account setting for memory upkeep in new Bots.',
        workedExample: 'Worked example',
        startsOff: 'Starts off',
        exampleRequest: 'Sample request',
        exampleReply: 'Sample reply',
        linkInSession: 'Link a conversation from External conversations in this Bot’s menu.',
        reviewSuggestedAutomation: ({ source }: { source: string }) => `Optional · Review Automation for linked ${source}`,
    };
}

export const botTemplateRecipientTranslations = {
    en: copy(['Make my own', 'Create Bot', 'Template source', 'Accepted version {version}', 'Follow template updates', 'Independent copy', 'Memory rules', 'Skills', 'Needs', 'Required', 'Optional', 'Inputs', 'Executable', 'Binary · Base64', 'Download', "Template changed. Review the current version before creating your copy.", "Choose where your copy runs. Create starts your Bot with the template instructions."], 'en'),
} satisfies Pick<Record<SupportedLanguage, ReturnType<typeof copy>>, 'en'>;
