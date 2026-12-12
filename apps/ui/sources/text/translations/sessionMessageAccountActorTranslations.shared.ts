import type { SupportedLanguage } from '../_all';



export type AccountActorTranslations = {
    externalInput: string;
    accountActorYou: string;
    accountActorFormerMember: string;
    accountActorUnnamedMember: string;
    accountActorSentBy: (params: { name: string }) => string;
};


export const sessionMessageAccountActorTranslationsEnglish: Pick<Record<SupportedLanguage, AccountActorTranslations>, "en"> = { en: { externalInput: 'External input', accountActorYou: 'You', accountActorFormerMember: 'Former member', accountActorUnnamedMember: 'Happier member', accountActorSentBy: ({ name }) => `Sent by ${name}` } };