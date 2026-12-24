import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "Hooks",
    description: "Comandos que o agente executa sozinho em certos momentos. Um interruptor altera as configurações de hooks do próprio agente, então outras sessões que as usam também podem mudar.",
    restartToApply: "As alterações valem depois que esta sessão reiniciar.",
    empty: "Este agente não tem hooks configurados.",
    unsupported: "Este agente não compartilha seus hooks com o Happier.",
    notRunning: "Os hooks aparecem aqui enquanto esta sessão está em execução.",
    readFailed: "Não foi possível ler os hooks deste agente.",
    changeFailed: "Não foi possível alterar este hook.",
    changeRefused: "O agente não permitiu esta alteração.",
    hookGone: "Este hook não está mais nas configurações do agente.",
    readOnly: "Somente leitura",
    allHooksSetting: "Todos os hooks",
    readOnlyReason: {
        policy: "Bloqueado por um administrador",
        unreadable: "Não foi possível ler este arquivo",
        allHooksSetting: "Substituído pela configuração de todos os hooks",
        editInFile: "Altere no próprio arquivo",
        legacyFile: "Arquivo antigo. Edite-o diretamente",
    },
    scope: {
        session: "Esta sessão",
        workspace: "Este projeto",
        user: "Todos os projetos",
        managed: "Gerenciado",
        plugin: "Plugin",
    },
};
