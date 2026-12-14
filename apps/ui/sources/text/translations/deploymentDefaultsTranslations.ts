import type { SupportedLanguage } from '../_all';

export type Copy = Readonly<{ accountDescription: string; projectDescription: string; useAccount: string; useBuiltin: string;
    sectionDeploys: string; resetBuiltin: string; resetAccount: string;
    retention: string; clearToInherit: string; projectTitle: string; alertChannels: string; alertsTo: string; accountLink: string;
    triggersTitle: string; triggersDescription: string; askedAtSetup: string;
    linkConnectedAccounts: string; linkSavedSecrets: string; linkCatalogSources: string; linkBackupStorage: string;
    linksTitle: string; linksDescription: string }>;
export const deploymentDefaultsTranslations = {
    en: {
        accountDescription: 'Defaults for new environments in your Account-owned projects. Team projects use their shared project defaults.',
        projectDescription: 'Used when you create an environment. Existing environments keep their own settings.',
        useAccount: 'Use Account default', useBuiltin: 'Use Happier’s default', sectionDeploys: 'Deploys', resetBuiltin: 'Reset to Happier’s defaults', resetAccount: 'Reset to your Account defaults', retention: 'Releases kept for rollback',
        clearToInherit: 'Clear to use the inherited default', projectTitle: 'Deployment settings', alertChannels: 'Notification channels', accountLink: 'Your deployment defaults',
        triggersTitle: "Triggers", triggersDescription: "Each environment runs its own triggers. Open one to see or add them.",
        askedAtSetup: 'Chosen when you set up each environment',
        linkConnectedAccounts: 'Connected Accounts',
        linkSavedSecrets: 'Saved Secrets',
        linkCatalogSources: 'App catalogs',
        alertsTo: 'Send alerts to',
        linkBackupStorage: 'Backup storage',
        linksTitle: 'What your deploys use',
        linksDescription: 'Accounts, secrets, app catalogs and storage that environments draw on, each managed on its own page.',
    },
} satisfies Pick<Record<SupportedLanguage, Copy>, 'en'>;
