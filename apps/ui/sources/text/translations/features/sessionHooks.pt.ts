import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "Hooks",
    description: "Comandos que o agente executa sozinho em certos momentos.",
    restartToApply: "As alterações valem depois que esta sessão reiniciar.",
    empty: "Este agente não tem hooks configurados.",
    unsupported: "Este agente não compartilha seus hooks com o Happier.",
    notRunning: "Os hooks aparecem aqui enquanto esta sessão está em execução.",
    readFailed: "Não foi possível ler os hooks deste agente.",
    changeFailed: "Não foi possível alterar este hook.",
    changeRefused: "O agente não permitiu esta alteração.",
    hookGone: "Este hook não está mais nas configurações do agente.",
    readOnly: "Somente leitura",
    turnOn: "Ativar",
    turnOff: "Desativar",
    confirmOn: ({ hook }) => `Ativar ${hook}?`,
    confirmOff: ({ hook }) => `Desativar ${hook}?`,
    confirmBody: "Isso altera as configurações de hooks do próprio agente, então outras sessões que as usam também podem mudar.",
    scope: {
        session: "Esta sessão",
        workspace: "Este projeto",
        user: "Todos os projetos",
        managed: "Gerenciado",
        plugin: "Plugin",
    },
};
