import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "Hooki",
    description: "Polecenia, które agent sam uruchamia w określonych momentach.",
    restartToApply: "Zmiany zaczną działać po ponownym uruchomieniu tej sesji.",
    empty: "Ten agent nie ma skonfigurowanych hooków.",
    unsupported: "Ten agent nie udostępnia swoich hooków Happierowi.",
    notRunning: "Hooki są tu widoczne, gdy ta sesja działa.",
    readFailed: "Nie udało się odczytać hooków tego agenta.",
    changeFailed: "Nie udało się zmienić tego hooka.",
    changeRefused: "Agent nie zezwolił na tę zmianę.",
    hookGone: "Tego hooka nie ma już w ustawieniach agenta.",
    readOnly: "Tylko do odczytu",
    turnOn: "Włącz",
    turnOff: "Wyłącz",
    confirmOn: ({ hook }) => `Włączyć ${hook}?`,
    confirmOff: ({ hook }) => `Wyłączyć ${hook}?`,
    confirmBody: "To zmienia ustawienia hooków samego agenta, więc inne sesje, które z nich korzystają, też mogą się zmienić.",
    scope: {
        session: "Ta sesja",
        workspace: "Ten projekt",
        user: "Wszystkie projekty",
        managed: "Zarządzany",
        plugin: "Wtyczka",
    },
};
