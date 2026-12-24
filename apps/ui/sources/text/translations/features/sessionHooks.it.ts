import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "Hook",
    description: "Comandi che l’agente esegue da solo in certi momenti. Un interruttore cambia le impostazioni degli hook dell’agente stesso, quindi possono cambiare anche le altre sessioni che le usano.",
    restartToApply: "Le modifiche si applicano dopo il riavvio di questa sessione.",
    empty: "Questo agente non ha hook configurati.",
    unsupported: "Questo agente non condivide i suoi hook con Happier.",
    notRunning: "Gli hook compaiono qui mentre questa sessione è in esecuzione.",
    readFailed: "Impossibile leggere gli hook di questo agente.",
    changeFailed: "Impossibile modificare questo hook.",
    changeRefused: "L’agente non ha consentito questa modifica.",
    hookGone: "Questo hook non è più nelle impostazioni dell’agente.",
    readOnly: "Sola lettura",
    allHooksSetting: "Tutti gli hook",
    readOnlyReason: {
        policy: "Bloccato da un amministratore",
        unreadable: "Impossibile leggere questo file",
        allHooksSetting: "Sostituito dall’impostazione di tutti gli hook",
        editInFile: "Modificalo nel suo file",
        legacyFile: "File precedente. Modificalo direttamente",
    },
    scope: {
        session: "Questa sessione",
        workspace: "Questo progetto",
        user: "Tutti i progetti",
        managed: "Gestito",
        plugin: "Plugin",
    },
};
