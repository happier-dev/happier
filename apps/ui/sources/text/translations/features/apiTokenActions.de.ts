import { createApiTokenActionsTranslations } from '../apiTokenActionsTranslations.shared';
export const apiTokenActions = createApiTokenActionsTranslations({
    custom: "Eigene Auswahl",
    customDescription: "Wähle die Aktionen einzeln aus.",
    customCount: "Gewählte Aktionen: {count}",
    chooseActions: "Aktionen wählen",
    readOnlyDescription: "Eingebaut. Jede Aktion, die nur liest, jetzt und später.",
    allDescription: "Alles, was deine Konto-Einstellungen erlauben, innerhalb der gewählten Sitzungen, Rechner und Modelle.",
    sharedDescription: "Es gehört jemand anderem und kann hier nicht verwendet werden. Mach dir eine eigene Kopie.",
    makeCopy: "Kopie von {name} erstellen",
    profilesUnread: "Deine Profile konnten nicht gelesen werden. Die Auswahl oben funktioniert trotzdem.",
    profilesNote: "Profile findest du unter Einstellungen → Aktionen. Eine Änderung gilt für jeden Schlüssel und jede Verbindung mit diesem Profil.",
});
