import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "Hooks",
    description: "Commandes que l’agent exécute de lui-même à certains moments. Un interrupteur modifie les réglages de hooks de l’agent lui-même. Les autres sessions qui les utilisent peuvent donc changer aussi.",
    restartToApply: "Les changements s’appliquent après le redémarrage de cette session.",
    empty: "Aucun hook n’est configuré pour cet agent.",
    unsupported: "Cet agent ne partage pas ses hooks avec Happier.",
    notRunning: "Les hooks s’affichent ici tant que cette session est en cours.",
    readFailed: "Impossible de lire les hooks de cet agent.",
    changeFailed: "Impossible de modifier ce hook.",
    changeRefused: "L’agent n’a pas autorisé ce changement.",
    hookGone: "Ce hook n’est plus dans les réglages de l’agent.",
    readOnly: "Lecture seule",
    allHooksSetting: "Tous les hooks",
    readOnlyReason: {
        policy: "Verrouillé par un administrateur",
        unreadable: "Impossible de lire ce fichier",
        allHooksSetting: "Remplacé par le réglage de tous les hooks",
        editInFile: "À modifier dans son fichier",
        legacyFile: "Ancien fichier. Modifiez-le directement",
    },
    scope: {
        session: "Cette session",
        workspace: "Ce projet",
        user: "Tous les projets",
        managed: "Géré",
        plugin: "Plugin",
    },
};
