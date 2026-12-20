import { createApiTokenActionsTranslations } from '../apiTokenActionsTranslations.shared';
export const apiTokenActions = createApiTokenActionsTranslations({
    custom: "Selecció pròpia",
    customDescription: "Tria les accions una per una.",
    customCount: "Accions triades: {count}",
    chooseActions: "Tria accions",
    readOnlyDescription: "Integrat. Totes les accions que només llegeixen, ara i més endavant.",
    allDescription: "Tot el que permet la configuració del teu compte, dins de les sessions, màquines i models que triïs.",
    sharedDescription: "És d’una altra persona, així que no es pot fer servir aquí. Fes-ne una còpia teva.",
    makeCopy: "Fes una còpia de {name}",
    profilesUnread: "No s’han pogut llegir els teus perfils. Encara pots fer servir les opcions de dalt.",
    profilesNote: "Els perfils són a Configuració → Accions. Un canvi arriba a totes les claus i connexions que el fan servir.",
});
