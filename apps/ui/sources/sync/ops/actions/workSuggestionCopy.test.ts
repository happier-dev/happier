import { expect, it, onTestFinished } from 'vitest';

import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings, t } from '@/text/i18n';

import { formatWorkSuggestionCopy } from './workSuggestionCopy';

it('shows the dated reason in the App language and uses the localized title for an unnamed Session', async () => {
    const previousLanguage = getPreferredLanguage();
    await preloadTranslationsForSettings('fr');
    setPreferredLanguageFromSettings('fr');
    onTestFinished(() => setPreferredLanguageFromSettings(previousLanguage));
    const sinceMs = new Date(2025, 0, 15, 12).getTime();
    const itemTitle = 'Réparer le déploiement';

    const blocked = formatWorkSuggestionCopy({
        itemTitle,
        sessionTitle: 'Bilan de mise en production',
        reason: { kind: 'item_blocked', sinceMs, statusReason: 'usageLimited' },
    });
    const completed = formatWorkSuggestionCopy({
        itemTitle,
        sessionTitle: null,
        reason: { kind: 'item_completed', sinceMs },
    });

    expect(blocked.whyNow).toMatch(/Bloqué.*15 janvier 2025.*Limite d’utilisation atteinte/u);
    expect(completed.whyNow).toMatch(/Terminé.*15 janvier 2025/u);
    expect(completed.prompt).toContain(itemTitle);
    expect(completed.prompt).toContain(t('session.untitled'));
});
