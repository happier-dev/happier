import { createApiTokenActionsTranslations } from '../apiTokenActionsTranslations.shared';
export const apiTokenActions = createApiTokenActionsTranslations({
    custom: "Seleção personalizada",
    customDescription: "Escolha as ações uma a uma.",
    customCount: "Ações escolhidas: {count}",
    chooseActions: "Escolher ações",
    readOnlyDescription: "Integrado. Todas as ações que só leem, agora e depois.",
    allDescription: "Tudo o que as configurações da sua conta permitem, dentro das sessões, máquinas e modelos escolhidos.",
    sharedDescription: "Pertence a outra pessoa, então não pode ser usado aqui. Faça sua própria cópia.",
    makeCopy: "Fazer uma cópia de {name}",
    profilesUnread: "Não foi possível ler os seus perfis. Você ainda pode usar as opções acima.",
    profilesNote: "Os perfis ficam em Configurações → Ações. Uma alteração chega a todas as chaves e conexões que o usam.",
});
