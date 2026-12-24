import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "Hooks",
    description: "Ordres que l’agent executa pel seu compte en determinats moments. Un interruptor canvia la configuració de hooks del mateix agent, de manera que també poden canviar altres sessions que la fan servir.",
    restartToApply: "Els canvis s’apliquen quan es reinicia aquesta sessió.",
    empty: "Aquest agent no té cap hook configurat.",
    unsupported: "Aquest agent no comparteix els seus hooks amb Happier.",
    notRunning: "Els hooks es mostren aquí mentre aquesta sessió està en marxa.",
    readFailed: "No s’han pogut llegir els hooks d’aquest agent.",
    changeFailed: "No s’ha pogut canviar aquest hook.",
    changeRefused: "L’agent no ha permès aquest canvi.",
    hookGone: "Aquest hook ja no és a la configuració de l’agent.",
    readOnly: "Només lectura",
    allHooksSetting: "Tots els hooks",
    readOnlyReason: {
        policy: "Bloquejat per un administrador",
        unreadable: "No s’ha pogut llegir aquest fitxer",
        allHooksSetting: "Anul·lat per la configuració de tots els hooks",
        editInFile: "Canvia-ho al seu fitxer",
        legacyFile: "Fitxer antic. Edita’l directament",
    },
    scope: {
        session: "Aquesta sessió",
        workspace: "Aquest projecte",
        user: "Tots els projectes",
        managed: "Gestionat",
        plugin: "Connector",
    },
};
