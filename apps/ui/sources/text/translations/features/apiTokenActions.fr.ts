import { createApiTokenActionsTranslations } from '../apiTokenActionsTranslations.shared';
export const apiTokenActions = createApiTokenActionsTranslations({
    custom: "Sélection personnalisée",
    customDescription: "Choisissez les actions une par une.",
    customCount: "Actions choisies : {count}",
    chooseActions: "Choisir des actions",
    readOnlyDescription: "Intégré. Toutes les actions qui ne font que lire, maintenant et plus tard.",
    allDescription: "Tout ce que permettent les réglages de votre compte, dans les sessions, machines et modèles choisis.",
    sharedDescription: "Il appartient à quelqu’un d’autre et ne peut pas servir ici. Faites-en votre propre copie.",
    makeCopy: "Faire une copie de {name}",
    profilesUnread: "Vos profils n’ont pas pu être lus. Les choix ci-dessus restent utilisables.",
    profilesNote: "Les profils se trouvent dans Réglages → Actions. Une modification atteint toutes les clés et connexions qui l’utilisent.",
});
