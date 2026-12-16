import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "Hooks",
    description: "Ordres que l’agent executa pel seu compte en determinats moments.",
    restartToApply: "Els canvis s’apliquen quan es reinicia aquesta sessió.",
    empty: "Aquest agent no té cap hook configurat.",
    unsupported: "Aquest agent no comparteix els seus hooks amb Happier.",
    notRunning: "Els hooks es mostren aquí mentre aquesta sessió està en marxa.",
    readFailed: "No s’han pogut llegir els hooks d’aquest agent.",
    changeFailed: "No s’ha pogut canviar aquest hook.",
    changeRefused: "L’agent no ha permès aquest canvi.",
    hookGone: "Aquest hook ja no és a la configuració de l’agent.",
    readOnly: "Només lectura",
    turnOn: "Activa",
    turnOff: "Desactiva",
    confirmOn: ({ hook }) => `Vols activar ${hook}?`,
    confirmOff: ({ hook }) => `Vols desactivar ${hook}?`,
    confirmBody: "Això canvia la configuració de hooks del mateix agent, de manera que també poden canviar altres sessions que la fan servir.",
    scope: {
        session: "Aquesta sessió",
        workspace: "Aquest projecte",
        user: "Tots els projectes",
        managed: "Gestionat",
        plugin: "Connector",
    },
};
