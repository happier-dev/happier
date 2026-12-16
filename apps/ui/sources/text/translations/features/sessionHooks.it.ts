import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "Hook",
    description: "Comandi che l’agente esegue da solo in certi momenti.",
    restartToApply: "Le modifiche si applicano dopo il riavvio di questa sessione.",
    empty: "Questo agente non ha hook configurati.",
    unsupported: "Questo agente non condivide i suoi hook con Happier.",
    notRunning: "Gli hook compaiono qui mentre questa sessione è in esecuzione.",
    readFailed: "Impossibile leggere gli hook di questo agente.",
    changeFailed: "Impossibile modificare questo hook.",
    changeRefused: "L’agente non ha consentito questa modifica.",
    hookGone: "Questo hook non è più nelle impostazioni dell’agente.",
    readOnly: "Sola lettura",
    turnOn: "Attiva",
    turnOff: "Disattiva",
    confirmOn: ({ hook }) => `Attivare ${hook}?`,
    confirmOff: ({ hook }) => `Disattivare ${hook}?`,
    confirmBody: "Questo cambia le impostazioni degli hook dell’agente stesso, quindi possono cambiare anche le altre sessioni che le usano.",
    scope: {
        session: "Questa sessione",
        workspace: "Questo progetto",
        user: "Tutti i progetti",
        managed: "Gestito",
        plugin: "Plugin",
    },
};
