/** Shared App copy for the Store kinds people make in Happier and publish as they are, and for the Store menu's groups. */
import { REGISTRY_KIND_WORDS_EN } from '@happier-dev/protocol/registries/registryKindCopy';

type LibraryKindCopy = Readonly<{ title: string; word: string; description: string; search: string }>;
export type StoreLibraryKindTranslation = Readonly<{
    prompt: LibraryKindCopy;
    promptBundle: LibraryKindCopy;
    role: LibraryKindCopy;
    launchProfile: LibraryKindCopy;
    approvalProfile: LibraryKindCopy;
    board: LibraryKindCopy;
    widget: LibraryKindCopy;
    projectSetup: LibraryKindCopy;
}>;
export type StoreKindGroupTranslation = Readonly<{ projects: string; design: string; personal: string; agents: string; work: string }>;

export const storeKindGroupTranslations = {
    en: { projects: 'Projects', design: 'Design', personal: 'Make it yours', agents: 'Agents and tools', work: 'Ways of working' },
    ca: { projects: 'Projectes', design: 'Disseny', personal: 'Fes-t’ho teu', agents: 'Agents i eines', work: 'Maneres de treballar' },
    de: { projects: 'Projekte', design: 'Design', personal: 'Nach deinem Geschmack', agents: 'Agenten und Tools', work: 'Arbeitsweisen' },
    es: { projects: 'Proyectos', design: 'Diseño', personal: 'A tu gusto', agents: 'Agentes y herramientas', work: 'Formas de trabajar' },
    fr: { projects: 'Projets', design: 'Design', personal: 'À votre goût', agents: 'Agents et outils', work: 'Façons de travailler' },
    it: { projects: 'Progetti', design: 'Design', personal: 'A modo tuo', agents: 'Agenti e strumenti', work: 'Modi di lavorare' },
    ja: { projects: 'プロジェクト', design: 'デザイン', personal: '自分好みに', agents: 'エージェントとツール', work: '作業の進め方' },
    pl: { projects: 'Projekty', design: 'Projektowanie', personal: 'Po swojemu', agents: 'Agenci i narzędzia', work: 'Sposoby pracy' },
    pt: { projects: 'Projetos', design: 'Design', personal: 'Do seu jeito', agents: 'Agentes e ferramentas', work: 'Formas de trabalhar' },
    ru: { projects: 'Проекты', design: 'Дизайн', personal: 'На ваш вкус', agents: 'Агенты и инструменты', work: 'Способы работы' },
    zhHans: { projects: '项目', design: '设计', personal: '个性化', agents: '代理与工具', work: '工作方式' },
    zhHant: { projects: '專案', design: '設計', personal: '個人化', agents: '代理與工具', work: '工作方式' },
} satisfies Record<string, StoreKindGroupTranslation>;

export const storeLibraryKindTranslations = {
    en: {
        prompt: { title: 'Prompts', word: REGISTRY_KIND_WORDS_EN.prompt, description: 'Written instructions to copy, change and reuse.', search: 'Search prompts' },
        promptBundle: { title: 'Prompt bundles', word: REGISTRY_KIND_WORDS_EN.promptBundle, description: 'Sets of prompts that belong together.', search: 'Search prompt bundles' },
        role: { title: 'Roles', word: REGISTRY_KIND_WORDS_EN.role, description: 'What an agent is good at and how it works, ready to give to a session or a workflow.', search: 'Search roles' },
        launchProfile: { title: 'Presets', word: REGISTRY_KIND_WORDS_EN.launchProfile, description: 'Saved ways to start a session. They never carry anyone’s secrets.', search: 'Search presets' },
        approvalProfile: { title: 'Approval profiles', word: REGISTRY_KIND_WORDS_EN.approvalProfile, description: 'Rules for what agents may do without asking. You review them before you use them.', search: 'Search approval profiles' },
        board: { title: 'Boards', word: REGISTRY_KIND_WORDS_EN.board, description: 'Ready-made layouts for keeping tasks and runs in view.', search: 'Search boards' },
        widget: { title: 'Widgets', word: REGISTRY_KIND_WORDS_EN.widget, description: 'Small views to put on your boards and dashboards.', search: 'Search widgets' },
        projectSetup: { title: 'Project setups', word: REGISTRY_KIND_WORDS_EN.projectSetup, description: 'Steps that get a project ready to work on.', search: 'Search project setups' },
    },
    ca: {
        prompt: { title: 'Prompts', word: 'Prompt', description: 'Instruccions escrites per copiar, canviar i reutilitzar.', search: 'Cerca prompts' },
        promptBundle: { title: 'Paquets de prompts', word: 'Paquet de prompts', description: 'Conjunts de prompts que van junts.', search: 'Cerca paquets de prompts' },
        role: { title: 'Rols', word: 'Rol', description: 'En què és bo un agent i com treballa, a punt per donar-lo a una sessió o a un flux de treball.', search: 'Cerca rols' },
        launchProfile: { title: 'Preajustos', word: 'Preajust', description: 'Maneres desades d’iniciar una sessió. Mai no porten els secrets de ningú.', search: 'Cerca preajustos' },
        approvalProfile: { title: 'Perfils d’aprovació', word: 'Perfil d’aprovació', description: 'Regles sobre què poden fer els agents sense preguntar. Les revises abans de fer-les servir.', search: 'Cerca perfils d’aprovació' },
        board: { title: 'Taulers', word: 'Tauler', description: 'Dissenys fets per tenir a la vista tasques i execucions.', search: 'Cerca taulers' },
        widget: { title: 'Ginys', word: 'Giny', description: 'Vistes petites per posar als teus taulers.', search: 'Cerca ginys' },
        projectSetup: { title: 'Configuracions de projecte', word: 'Configuració de projecte', description: 'Passos que deixen un projecte a punt per treballar-hi.', search: 'Cerca configuracions de projecte' },
    },
    de: {
        prompt: { title: 'Prompts', word: 'Prompt', description: 'Geschriebene Anweisungen zum Kopieren, Ändern und Wiederverwenden.', search: 'Prompts suchen' },
        promptBundle: { title: 'Prompt-Pakete', word: 'Prompt-Paket', description: 'Prompts, die zusammengehören.', search: 'Prompt-Pakete suchen' },
        role: { title: 'Rollen', word: 'Rolle', description: 'Was ein Agent gut kann und wie er arbeitet, bereit für eine Sitzung oder einen Workflow.', search: 'Rollen suchen' },
        launchProfile: { title: 'Voreinstellungen', word: 'Voreinstellung', description: 'Gespeicherte Arten, eine Sitzung zu starten. Sie enthalten nie Geheimnisse anderer.', search: 'Voreinstellungen suchen' },
        approvalProfile: { title: 'Freigabeprofile', word: 'Freigabeprofil', description: 'Regeln, was Agenten ohne Nachfrage dürfen. Du prüfst sie, bevor du sie nutzt.', search: 'Freigabeprofile suchen' },
        board: { title: 'Boards', word: 'Board', description: 'Fertige Layouts, um Aufgaben und Läufe im Blick zu behalten.', search: 'Boards suchen' },
        widget: { title: 'Widgets', word: 'Widget', description: 'Kleine Ansichten für deine Boards und Dashboards.', search: 'Widgets suchen' },
        projectSetup: { title: 'Projekteinrichtungen', word: 'Projekteinrichtung', description: 'Schritte, die ein Projekt startklar machen.', search: 'Projekteinrichtungen suchen' },
    },
    es: {
        prompt: { title: 'Prompts', word: 'Prompt', description: 'Instrucciones escritas para copiar, cambiar y reutilizar.', search: 'Buscar prompts' },
        promptBundle: { title: 'Paquetes de prompts', word: 'Paquete de prompts', description: 'Conjuntos de prompts que van juntos.', search: 'Buscar paquetes de prompts' },
        role: { title: 'Roles', word: 'Rol', description: 'En qué es bueno un agente y cómo trabaja, listo para una sesión o un flujo de trabajo.', search: 'Buscar roles' },
        launchProfile: { title: 'Preajustes', word: 'Preajuste', description: 'Formas guardadas de iniciar una sesión. Nunca llevan los secretos de nadie.', search: 'Buscar preajustes' },
        approvalProfile: { title: 'Perfiles de aprobación', word: 'Perfil de aprobación', description: 'Reglas sobre lo que los agentes pueden hacer sin preguntar. Las revisas antes de usarlas.', search: 'Buscar perfiles de aprobación' },
        board: { title: 'Tableros', word: 'Tablero', description: 'Diseños listos para tener a la vista tareas y ejecuciones.', search: 'Buscar tableros' },
        widget: { title: 'Widgets', word: 'Widget', description: 'Vistas pequeñas para poner en tus tableros y paneles.', search: 'Buscar widgets' },
        projectSetup: { title: 'Configuraciones de proyecto', word: 'Configuración de proyecto', description: 'Pasos que dejan un proyecto listo para trabajar.', search: 'Buscar configuraciones de proyecto' },
    },
    fr: {
        prompt: { title: 'Prompts', word: 'Prompt', description: 'Des instructions écrites à copier, modifier et réutiliser.', search: 'Rechercher des prompts' },
        promptBundle: { title: 'Lots de prompts', word: 'Lot de prompts', description: 'Des prompts qui vont ensemble.', search: 'Rechercher des lots de prompts' },
        role: { title: 'Rôles', word: 'Rôle', description: 'Ce qu’un agent sait bien faire et sa façon de travailler, à donner à une session ou à un workflow.', search: 'Rechercher des rôles' },
        launchProfile: { title: 'Préréglages', word: 'Préréglage', description: 'Des façons enregistrées de démarrer une session. Ils ne contiennent jamais les secrets de quelqu’un.', search: 'Rechercher des préréglages' },
        approvalProfile: { title: 'Profils d’approbation', word: 'Profil d’approbation', description: 'Des règles sur ce que les agents peuvent faire sans demander. Vous les relisez avant de les utiliser.', search: 'Rechercher des profils d’approbation' },
        board: { title: 'Tableaux', word: 'Tableau', description: 'Des dispositions prêtes à l’emploi pour garder tâches et exécutions sous les yeux.', search: 'Rechercher des tableaux' },
        widget: { title: 'Widgets', word: 'Widget', description: 'De petites vues à poser sur vos tableaux.', search: 'Rechercher des widgets' },
        projectSetup: { title: 'Configurations de projet', word: 'Configuration de projet', description: 'Les étapes qui préparent un projet au travail.', search: 'Rechercher des configurations de projet' },
    },
    it: {
        prompt: { title: 'Prompt', word: 'Prompt', description: 'Istruzioni scritte da copiare, modificare e riutilizzare.', search: 'Cerca prompt' },
        promptBundle: { title: 'Pacchetti di prompt', word: 'Pacchetto di prompt', description: 'Prompt che vanno insieme.', search: 'Cerca pacchetti di prompt' },
        role: { title: 'Ruoli', word: 'Ruolo', description: 'In cosa è bravo un agente e come lavora, pronto per una sessione o un flusso di lavoro.', search: 'Cerca ruoli' },
        launchProfile: { title: 'Preimpostazioni', word: 'Preimpostazione', description: 'Modi salvati per avviare una sessione. Non contengono mai i segreti di nessuno.', search: 'Cerca preimpostazioni' },
        approvalProfile: { title: 'Profili di approvazione', word: 'Profilo di approvazione', description: 'Regole su ciò che gli agenti possono fare senza chiedere. Le controlli prima di usarle.', search: 'Cerca profili di approvazione' },
        board: { title: 'Bacheche', word: 'Bacheca', description: 'Layout pronti per tenere d’occhio attività ed esecuzioni.', search: 'Cerca bacheche' },
        widget: { title: 'Widget', word: 'Widget', description: 'Piccole viste da mettere sulle tue bacheche.', search: 'Cerca widget' },
        projectSetup: { title: 'Configurazioni di progetto', word: 'Configurazione di progetto', description: 'I passaggi che preparano un progetto al lavoro.', search: 'Cerca configurazioni di progetto' },
    },
    ja: {
        prompt: { title: 'プロンプト', word: 'プロンプト', description: 'コピーして書き換え、繰り返し使える指示文。', search: 'プロンプトを検索' },
        promptBundle: { title: 'プロンプト集', word: 'プロンプト集', description: '組み合わせて使うプロンプトのまとまり。', search: 'プロンプト集を検索' },
        role: { title: 'ロール', word: 'ロール', description: 'エージェントの得意分野と進め方。セッションやワークフローに割り当てられます。', search: 'ロールを検索' },
        launchProfile: { title: 'プリセット', word: 'プリセット', description: '保存されたセッションの始め方。誰かの秘密情報が含まれることはありません。', search: 'プリセットを検索' },
        approvalProfile: { title: '承認プロファイル', word: '承認プロファイル', description: 'エージェントが確認なしでできることのルール。使う前に内容を確認します。', search: '承認プロファイルを検索' },
        board: { title: 'ボード', word: 'ボード', description: 'タスクと実行を見渡せる、できあいのレイアウト。', search: 'ボードを検索' },
        widget: { title: 'ウィジェット', word: 'ウィジェット', description: 'ボードやダッシュボードに置く小さな表示。', search: 'ウィジェットを検索' },
        projectSetup: { title: 'プロジェクト設定', word: 'プロジェクト設定', description: 'プロジェクトを作業できる状態にする手順。', search: 'プロジェクト設定を検索' },
    },
    pl: {
        prompt: { title: 'Prompty', word: 'Prompt', description: 'Gotowe instrukcje do skopiowania, zmiany i ponownego użycia.', search: 'Szukaj promptów' },
        promptBundle: { title: 'Pakiety promptów', word: 'Pakiet promptów', description: 'Prompty, które działają razem.', search: 'Szukaj pakietów promptów' },
        role: { title: 'Role', word: 'Rola', description: 'W czym agent jest dobry i jak pracuje, gotowe do użycia w sesji lub przepływie pracy.', search: 'Szukaj ról' },
        launchProfile: { title: 'Ustawienia wstępne', word: 'Ustawienie wstępne', description: 'Zapisane sposoby rozpoczynania sesji. Nigdy nie zawierają cudzych sekretów.', search: 'Szukaj ustawień wstępnych' },
        approvalProfile: { title: 'Profile zatwierdzania', word: 'Profil zatwierdzania', description: 'Zasady tego, co agenci mogą robić bez pytania. Sprawdzasz je przed użyciem.', search: 'Szukaj profili zatwierdzania' },
        board: { title: 'Tablice', word: 'Tablica', description: 'Gotowe układy, dzięki którym masz zadania i uruchomienia na oku.', search: 'Szukaj tablic' },
        widget: { title: 'Widżety', word: 'Widżet', description: 'Małe widoki do umieszczenia na tablicach i pulpitach.', search: 'Szukaj widżetów' },
        projectSetup: { title: 'Konfiguracje projektu', word: 'Konfiguracja projektu', description: 'Kroki, które przygotowują projekt do pracy.', search: 'Szukaj konfiguracji projektu' },
    },
    pt: {
        prompt: { title: 'Prompts', word: 'Prompt', description: 'Instruções escritas para copiar, mudar e reutilizar.', search: 'Buscar prompts' },
        promptBundle: { title: 'Pacotes de prompts', word: 'Pacote de prompts', description: 'Prompts que funcionam juntos.', search: 'Buscar pacotes de prompts' },
        role: { title: 'Funções', word: 'Função', description: 'No que um agente é bom e como ele trabalha, pronto para uma sessão ou um fluxo de trabalho.', search: 'Buscar funções' },
        launchProfile: { title: 'Predefinições', word: 'Predefinição', description: 'Formas salvas de iniciar uma sessão. Nunca levam os segredos de ninguém.', search: 'Buscar predefinições' },
        approvalProfile: { title: 'Perfis de aprovação', word: 'Perfil de aprovação', description: 'Regras do que os agentes podem fazer sem perguntar. Você as revisa antes de usar.', search: 'Buscar perfis de aprovação' },
        board: { title: 'Quadros', word: 'Quadro', description: 'Layouts prontos para manter tarefas e execuções à vista.', search: 'Buscar quadros' },
        widget: { title: 'Widgets', word: 'Widget', description: 'Pequenas visualizações para colocar nos seus quadros e painéis.', search: 'Buscar widgets' },
        projectSetup: { title: 'Configurações de projeto', word: 'Configuração de projeto', description: 'Passos que deixam um projeto pronto para o trabalho.', search: 'Buscar configurações de projeto' },
    },
    ru: {
        prompt: { title: 'Промпты', word: 'Промпт', description: 'Готовые инструкции: скопируйте, измените и используйте снова.', search: 'Искать промпты' },
        promptBundle: { title: 'Пакеты промптов', word: 'Пакет промптов', description: 'Промпты, которые работают вместе.', search: 'Искать пакеты промптов' },
        role: { title: 'Роли', word: 'Роль', description: 'В чём силён агент и как он работает — для сеанса или рабочего процесса.', search: 'Искать роли' },
        launchProfile: { title: 'Наборы настроек', word: 'Набор настроек', description: 'Сохранённые способы начать сеанс. В них никогда нет чужих секретов.', search: 'Искать наборы настроек' },
        approvalProfile: { title: 'Профили подтверждения', word: 'Профиль подтверждения', description: 'Правила того, что агенты могут делать без вопроса. Вы проверяете их перед использованием.', search: 'Искать профили подтверждения' },
        board: { title: 'Доски', word: 'Доска', description: 'Готовые макеты, чтобы задачи и запуски были на виду.', search: 'Искать доски' },
        widget: { title: 'Виджеты', word: 'Виджет', description: 'Небольшие представления для ваших досок и панелей.', search: 'Искать виджеты' },
        projectSetup: { title: 'Настройки проекта', word: 'Настройка проекта', description: 'Шаги, которые готовят проект к работе.', search: 'Искать настройки проекта' },
    },
    zhHans: {
        prompt: { title: '提示词', word: '提示词', description: '可复制、修改和重复使用的书面指令。', search: '搜索提示词' },
        promptBundle: { title: '提示词包', word: '提示词包', description: '配套使用的一组提示词。', search: '搜索提示词包' },
        role: { title: '角色', word: '角色', description: '代理擅长什么、如何工作，可直接用于会话或工作流。', search: '搜索角色' },
        launchProfile: { title: '预设', word: '预设', description: '保存好的会话启动方式，绝不包含任何人的密钥。', search: '搜索预设' },
        approvalProfile: { title: '审批配置', word: '审批配置', description: '规定代理无需询问即可执行的操作。使用前由你查看。', search: '搜索审批配置' },
        board: { title: '看板', word: '看板', description: '现成的布局，让任务和运行一目了然。', search: '搜索看板' },
        widget: { title: '组件', word: '组件', description: '可放在看板和仪表板上的小视图。', search: '搜索组件' },
        projectSetup: { title: '项目设置', word: '项目设置', description: '让项目准备就绪的步骤。', search: '搜索项目设置' },
    },
    zhHant: {
        prompt: { title: '提示詞', word: '提示詞', description: '可複製、修改和重複使用的書面指令。', search: '搜尋提示詞' },
        promptBundle: { title: '提示詞套件', word: '提示詞套件', description: '搭配使用的一組提示詞。', search: '搜尋提示詞套件' },
        role: { title: '角色', word: '角色', description: '代理擅長什麼、如何工作，可直接用於工作階段或工作流程。', search: '搜尋角色' },
        launchProfile: { title: '預設', word: '預設', description: '儲存好的工作階段啟動方式，絕不包含任何人的密鑰。', search: '搜尋預設' },
        approvalProfile: { title: '核准設定檔', word: '核准設定檔', description: '規定代理無需詢問即可執行的操作。使用前由你檢視。', search: '搜尋核准設定檔' },
        board: { title: '看板', word: '看板', description: '現成的版面，讓任務和執行一目了然。', search: '搜尋看板' },
        widget: { title: '小工具', word: '小工具', description: '可放在看板和儀表板上的小檢視。', search: '搜尋小工具' },
        projectSetup: { title: '專案設定', word: '專案設定', description: '讓專案準備就緒的步驟。', search: '搜尋專案設定' },
    },
} satisfies Record<string, StoreLibraryKindTranslation>;
