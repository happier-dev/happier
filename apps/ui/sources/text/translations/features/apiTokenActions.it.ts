import { createApiTokenActionsTranslations } from '../apiTokenActionsTranslations.shared';
export const apiTokenActions = createApiTokenActionsTranslations({
    custom: "Selezione personalizzata",
    customDescription: "Scegli le azioni una per una.",
    customCount: "Azioni scelte: {count}",
    chooseActions: "Scegli azioni",
    readOnlyDescription: "Integrato. Tutte le azioni che leggono soltanto, ora e in futuro.",
    allDescription: "Tutto ciò che consentono le impostazioni del tuo account, entro le sessioni, le macchine e i modelli scelti.",
    sharedDescription: "Appartiene a un’altra persona, quindi qui non si può usare. Creane una copia tua.",
    makeCopy: "Crea una copia di {name}",
    profilesUnread: "Non è stato possibile leggere i tuoi profili. Puoi comunque usare le scelte qui sopra.",
    profilesNote: "I profili si trovano in Impostazioni → Azioni. Una modifica arriva a tutte le chiavi e connessioni che lo usano.",
});
