// Tooling aggregate. Product locale roots import only their locale payload.
import { keptPagesTranslations as en } from './features/en';
import { keptPagesTranslations as ca } from './features/ca';
import { keptPagesTranslations as de } from './features/de';
import { keptPagesTranslations as es } from './features/es';
import { keptPagesTranslations as fr } from './features/fr';
import { keptPagesTranslations as it } from './features/it';
import { keptPagesTranslations as ja } from './features/ja';
import { keptPagesTranslations as pl } from './features/pl';
import { keptPagesTranslations as pt } from './features/pt';
import { keptPagesTranslations as ru } from './features/ru';
import { keptPagesTranslations as zhHans } from './features/zh-Hans';
import { keptPagesTranslations as zhHant } from './features/zh-Hant';

export const keptPagesTranslations = {
    ...en.keptPagesTranslations,
    ...ca.keptPagesTranslations,
    ...de.keptPagesTranslations,
    ...es.keptPagesTranslations,
    ...fr.keptPagesTranslations,
    ...it.keptPagesTranslations,
    ...ja.keptPagesTranslations,
    ...pl.keptPagesTranslations,
    ...pt.keptPagesTranslations,
    ...ru.keptPagesTranslations,
    ...zhHans.keptPagesTranslations,
    ...zhHant.keptPagesTranslations,
};
