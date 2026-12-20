import { createApiTokenActionsTranslations } from '../apiTokenActionsTranslations.shared';
export const apiTokenActions = createApiTokenActionsTranslations({
    custom: "Selección propia",
    customDescription: "Elige las acciones una a una.",
    customCount: "Acciones elegidas: {count}",
    chooseActions: "Elegir acciones",
    readOnlyDescription: "Integrado. Todas las acciones que solo leen, ahora y después.",
    allDescription: "Todo lo que permiten los ajustes de tu cuenta, dentro de las sesiones, máquinas y modelos que elijas.",
    sharedDescription: "Es de otra persona, así que no se puede usar aquí. Haz tu propia copia.",
    makeCopy: "Hacer una copia de {name}",
    profilesUnread: "No se pudieron leer tus perfiles. Aún puedes usar las opciones de arriba.",
    profilesNote: "Los perfiles están en Ajustes → Acciones. Un cambio llega a todas las claves y conexiones que lo usan.",
});
