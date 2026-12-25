import type { SupportedLanguage } from '../_all';



export type AccountActorTranslations = {
    externalInput: string;
    accountActorYou: string;
    accountActorFormerMember: string;
    accountActorUnnamedMember: string;
    /** Who sent a message an Agent wrote into a shared Session. */
    accountActorYourAgent: string;
    accountActorAgentOf: (params: { name: string }) => string;
    accountActorSentBy: (params: { name: string }) => string;
};


export const sessionMessageAccountActorTranslationsEnglish: Pick<Record<SupportedLanguage, AccountActorTranslations>, "en"> = { en: { externalInput: 'External input', accountActorYou: 'You', accountActorFormerMember: 'Former member', accountActorUnnamedMember: 'Happier member', accountActorYourAgent: 'Your Agent', accountActorAgentOf: ({ name }) => `${name}\u2019s Agent`, accountActorSentBy: ({ name }) => `Sent by ${name}` } };