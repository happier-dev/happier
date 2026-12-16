import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "Hooks",
    description: "Befehle, die der Agent zu bestimmten Zeitpunkten selbst ausführt.",
    restartToApply: "Änderungen gelten nach einem Neustart dieser Sitzung.",
    empty: "Für diesen Agenten sind keine Hooks eingerichtet.",
    unsupported: "Dieser Agent teilt seine Hooks nicht mit Happier.",
    notRunning: "Hooks erscheinen hier, solange diese Sitzung läuft.",
    readFailed: "Die Hooks dieses Agenten konnten nicht gelesen werden.",
    changeFailed: "Dieser Hook konnte nicht geändert werden.",
    changeRefused: "Der Agent hat diese Änderung nicht zugelassen.",
    hookGone: "Dieser Hook ist nicht mehr in den Einstellungen des Agenten.",
    readOnly: "Schreibgeschützt",
    turnOn: "Einschalten",
    turnOff: "Ausschalten",
    confirmOn: ({ hook }) => `${hook} einschalten?`,
    confirmOff: ({ hook }) => `${hook} ausschalten?`,
    confirmBody: "Das ändert die eigenen Hook-Einstellungen des Agenten. Andere Sitzungen, die sie verwenden, können sich dadurch ebenfalls ändern.",
    scope: {
        session: "Diese Sitzung",
        workspace: "Dieses Projekt",
        user: "Alle Projekte",
        managed: "Verwaltet",
        plugin: "Plugin",
    },
};
