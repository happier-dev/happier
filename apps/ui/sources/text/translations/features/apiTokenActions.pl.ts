import { createApiTokenActionsTranslations } from '../apiTokenActionsTranslations.shared';
export const apiTokenActions = createApiTokenActionsTranslations({
    custom: "Własny wybór",
    customDescription: "Wybierz działania pojedynczo.",
    customCount: "Wybrane działania: {count}",
    chooseActions: "Wybierz działania",
    readOnlyDescription: "Wbudowany. Każde działanie, które tylko odczytuje, teraz i później.",
    allDescription: "Wszystko, na co pozwalają ustawienia konta, w ramach wybranych sesji, maszyn i modeli.",
    sharedDescription: "Należy do kogoś innego, więc nie można go tu użyć. Utwórz własną kopię.",
    makeCopy: "Utwórz kopię profilu {name}",
    profilesUnread: "Nie udało się odczytać twoich profili. Nadal możesz użyć opcji powyżej.",
    profilesNote: "Profile znajdziesz w Ustawienia → Działania. Zmiana profilu dotyczy każdego klucza i połączenia, które go używa.",
});
