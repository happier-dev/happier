import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "Hooks",
    description: "Comandos que el agente ejecuta por su cuenta en ciertos momentos.",
    restartToApply: "Los cambios se aplican cuando se reinicia esta sesión.",
    empty: "Este agente no tiene hooks configurados.",
    unsupported: "Este agente no comparte sus hooks con Happier.",
    notRunning: "Los hooks aparecen aquí mientras esta sesión está en marcha.",
    readFailed: "No se pudieron leer los hooks de este agente.",
    changeFailed: "No se pudo cambiar este hook.",
    changeRefused: "El agente no permitió este cambio.",
    hookGone: "Este hook ya no está en la configuración del agente.",
    readOnly: "Solo lectura",
    turnOn: "Activar",
    turnOff: "Desactivar",
    confirmOn: ({ hook }) => `¿Activar ${hook}?`,
    confirmOff: ({ hook }) => `¿Desactivar ${hook}?`,
    confirmBody: "Esto cambia la configuración de hooks del propio agente, así que también pueden cambiar otras sesiones que la usan.",
    scope: {
        session: "Esta sesión",
        workspace: "Este proyecto",
        user: "Todos los proyectos",
        managed: "Gestionado",
        plugin: "Complemento",
    },
};
