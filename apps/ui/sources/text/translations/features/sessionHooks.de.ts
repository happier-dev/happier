import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "Hooks",
    description: "Befehle, die der Agent zu bestimmten Zeitpunkten selbst ausführt. Ein Schalter ändert die eigenen Hook-Einstellungen des Agenten. Andere Sessions, die sie verwenden, können sich dadurch ebenfalls ändern.",
    restartToApply: "Änderungen gelten nach einem Neustart dieser Session.",
    empty: "Für diesen Agenten sind keine Hooks eingerichtet.",
    unsupported: "Dieser Agent teilt seine Hooks nicht mit Happier.",
    notRunning: "Hooks erscheinen hier, solange diese Session läuft.",
    readFailed: "Die Hooks dieses Agenten konnten nicht gelesen werden.",
    changeFailed: "Dieser Hook konnte nicht geändert werden.",
    changeRefused: "Der Agent hat diese Änderung nicht zugelassen.",
    hookGone: "Dieser Hook ist nicht mehr in den Einstellungen des Agenten.",
    readOnly: "Schreibgeschützt",
    allHooksSetting: "Alle Hooks",
    readOnlyReason: {
        policy: "Von einem Administrator gesperrt",
        unreadable: "Diese Datei konnte nicht gelesen werden",
        allHooksSetting: "Durch die Einstellung für alle Hooks überschrieben",
        editInFile: "In der Datei selbst ändern",
        legacyFile: "Alte Datei. Direkt bearbeiten",
    },
    scope: {
        session: "Diese Session",
        workspace: "Dieses Projekt",
        user: "Alle Projekte",
        managed: "Verwaltet",
        plugin: "Plugin",
    },
};
