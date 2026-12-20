import { createApiTokenActionsTranslations } from '../apiTokenActionsTranslations.shared';
export const apiTokenActions = createApiTokenActionsTranslations({
    custom: "Свой выбор",
    customDescription: "Выберите действия по одному.",
    customCount: "Выбрано действий: {count}",
    chooseActions: "Выбрать действия",
    readOnlyDescription: "Встроенный. Все действия, которые только читают, сейчас и в будущем.",
    allDescription: "Всё, что разрешают настройки аккаунта, в пределах выбранных сессий, машин и моделей.",
    sharedDescription: "Он принадлежит другому человеку, поэтому здесь его использовать нельзя. Сделайте свою копию.",
    makeCopy: "Сделать копию профиля {name}",
    profilesUnread: "Не удалось прочитать ваши профили. Варианты выше по-прежнему доступны.",
    profilesNote: "Профили находятся в «Настройки» → «Действия». Изменение профиля касается каждого ключа и подключения, которые его используют.",
});
