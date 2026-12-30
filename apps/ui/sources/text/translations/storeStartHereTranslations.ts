/**
 * What a Store page says to somebody new: the promise under a From Happier shelf, and for a kind nobody has shared
 * yet, one sentence on what it is good for with the button that leads to where one is made.
 */
export type StoreStartHereTranslation = Readonly<{
    fromHappier: Readonly<{ workflow: string; plugin: string }>;
    invite: Readonly<{
        designSystem: string; designTemplate: string; asset: string; board: string; widget: string; projectSetup: string;
        prompt: string; promptBundle: string; role: string; launchProfile: string; approvalProfile: string;
    }>;
    open: Readonly<{ design: string; boards: string; projects: string; skill: string; preset: string; approvals: string }>;
    /** My listings, while the community's own server does not offer publishing. */
    publishNotOpen: string;
}>;

export const storeStartHereTranslations = {
    en: {
        fromHappier: {
            workflow: 'Ready to run as they are. Open one to see its steps, or start it right away.',
            plugin: 'Already part of Happier, nothing to install.',
        },
        invite: {
            designSystem: 'Settle your colours, type and components once, and every design follows them.',
            designTemplate: 'Describe a screen or a page and shape it with an agent until it’s yours.',
            asset: 'Keep your icons and pictures in one place. Illustrations are already in Studio, under Insert.',
            board: 'Put tasks, runs and widgets side by side, and see at a glance where things stand.',
            widget: 'Describe the small view you’d like on your Home, and an agent puts it there.',
            projectSetup: 'Write down once how a project gets ready, and it starts the same way on every computer.',
            prompt: 'Save the words you keep typing and use them again in any session.',
            promptBundle: 'Keep a prompt and the files it needs together as a skill your agents can use.',
            role: 'Give an agent one job to stick to, like reviewing or testing.',
            launchProfile: 'Save the agent, model and settings you like, and start your next session with them.',
            approvalProfile: 'Decide once what agents may do without asking you, and use it wherever they work.',
        },
        open: { design: 'Open Design', boards: 'Open Boards', projects: 'Open Projects', skill: 'New skill', preset: 'New preset', approvals: 'Set approvals' },
        publishNotOpen: 'Publishing to Happier Community isn’t open yet.',
    },
    ca: {
        fromHappier: {
            workflow: 'A punt per executar tal com són. Obre’n un per veure’n els passos o inicia’l ara mateix.',
            plugin: 'Ja formen part de Happier, no cal instal·lar res.',
        },
        invite: {
            designSystem: 'Defineix un cop els colors, la tipografia i els components, i tots els dissenys els seguiran.',
            designTemplate: 'Descriu una pantalla o una pàgina i dona-li forma amb un agent fins que sigui teva.',
            asset: 'Tingues les icones i les imatges en un sol lloc. Les il·lustracions ja són a Studio, a Insereix.',
            board: 'Posa tasques, execucions i ginys costat a costat i veu d’un cop d’ull com va tot.',
            widget: 'Descriu la petita vista que voldries a l’inici i un agent la hi posarà.',
            projectSetup: 'Escriu un cop com es prepara un projecte i arrencarà igual a tots els ordinadors.',
            prompt: 'Desa les paraules que sempre tornes a escriure i fes-les servir en qualsevol sessió.',
            promptBundle: 'Guarda un prompt i els fitxers que necessita junts, com una habilitat que els teus agents poden fer servir.',
            role: 'Dona a un agent una sola feina, com ara revisar o provar.',
            launchProfile: 'Desa l’agent, el model i la configuració que t’agraden i comença-hi la propera sessió.',
            approvalProfile: 'Decideix un cop què poden fer els agents sense preguntar-te i fes-ho servir allà on treballin.',
        },
        open: { design: 'Obre Design', boards: 'Obre els taulers', projects: 'Obre els projectes', skill: 'Habilitat nova', preset: 'Preajust nou', approvals: 'Defineix les aprovacions' },
        publishNotOpen: 'Encara no es pot publicar a Happier Community.',
    },
    de: {
        fromHappier: {
            workflow: 'Sofort einsatzbereit. Öffne einen, um seine Schritte zu sehen, oder starte ihn direkt.',
            plugin: 'Schon in Happier enthalten, nichts zu installieren.',
        },
        invite: {
            designSystem: 'Leg Farben, Schrift und Komponenten einmal fest, und jedes Design hält sich daran.',
            designTemplate: 'Beschreib einen Bildschirm oder eine Seite und feile mit einem Agenten daran, bis alles passt.',
            asset: 'Sammle deine Icons und Bilder an einem Ort. Illustrationen findest du schon in Studio unter Einfügen.',
            board: 'Stell Aufgaben, Läufe und Widgets nebeneinander und sieh auf einen Blick, wie es steht.',
            widget: 'Beschreib die kleine Ansicht, die du auf deiner Startseite möchtest, und ein Agent legt sie dort an.',
            projectSetup: 'Schreib einmal auf, wie ein Projekt startklar wird, und es startet auf jedem Computer gleich.',
            prompt: 'Speichere, was du immer wieder tippst, und nutze es in jeder Session.',
            promptBundle: 'Halte einen Prompt und seine Dateien zusammen, als Skill, den deine Agenten nutzen können.',
            role: 'Gib einem Agenten genau eine Aufgabe, zum Beispiel Prüfen oder Testen.',
            launchProfile: 'Speichere Agent, Modell und Einstellungen, die du magst, und starte damit deine nächste Session.',
            approvalProfile: 'Entscheide einmal, was Agenten ohne Nachfrage dürfen, und nutze es überall, wo sie arbeiten.',
        },
        open: { design: 'Design öffnen', boards: 'Boards öffnen', projects: 'Projekte öffnen', skill: 'Neuer Skill', preset: 'Neue Voreinstellung', approvals: 'Freigaben festlegen' },
        publishNotOpen: 'In Happier Community kannst du noch nichts veröffentlichen.',
    },
    es: {
        fromHappier: {
            workflow: 'Listos para ejecutar tal como están. Abre uno para ver sus pasos o inícialo ahora mismo.',
            plugin: 'Ya forman parte de Happier, no hay nada que instalar.',
        },
        invite: {
            designSystem: 'Define una vez tus colores, tipografía y componentes, y todos tus diseños los seguirán.',
            designTemplate: 'Describe una pantalla o una página y dale forma con un agente hasta que sea tuya.',
            asset: 'Ten tus iconos e imágenes en un solo lugar. Las ilustraciones ya están en Studio, en Insertar.',
            board: 'Pon tareas, ejecuciones y widgets lado a lado y mira de un vistazo cómo va todo.',
            widget: 'Describe la pequeña vista que quieres en tu inicio y un agente la pondrá ahí.',
            projectSetup: 'Escribe una vez cómo se prepara un proyecto y arrancará igual en todos los ordenadores.',
            prompt: 'Guarda lo que siempre vuelves a escribir y úsalo en cualquier sesión.',
            promptBundle: 'Guarda un prompt y los archivos que necesita juntos, como una habilidad que tus agentes pueden usar.',
            role: 'Dale a un agente una sola tarea, como revisar o probar.',
            launchProfile: 'Guarda el agente, el modelo y los ajustes que te gustan y empieza con ellos tu próxima sesión.',
            approvalProfile: 'Decide una vez qué pueden hacer los agentes sin preguntarte y úsalo allí donde trabajen.',
        },
        open: { design: 'Abrir Design', boards: 'Abrir tableros', projects: 'Abrir proyectos', skill: 'Nueva habilidad', preset: 'Nuevo preajuste', approvals: 'Definir aprobaciones' },
        publishNotOpen: 'Todavía no se puede publicar en Happier Community.',
    },
    fr: {
        fromHappier: {
            workflow: 'Prêts à l’emploi. Ouvrez-en un pour voir ses étapes, ou lancez-le tout de suite.',
            plugin: 'Déjà inclus dans Happier, rien à installer.',
        },
        invite: {
            designSystem: 'Fixez une fois vos couleurs, votre typographie et vos composants, et chaque design les suit.',
            designTemplate: 'Décrivez un écran ou une page et façonnez-le avec un agent jusqu’à ce qu’il vous plaise.',
            asset: 'Gardez vos icônes et vos images au même endroit. Des illustrations sont déjà dans Studio, sous Insérer.',
            board: 'Placez tâches, exécutions et widgets côte à côte et voyez d’un coup d’œil où tout en est.',
            widget: 'Décrivez la petite vue que vous aimeriez sur votre accueil, et un agent l’y ajoute.',
            projectSetup: 'Notez une fois comment préparer un projet, et il démarre de la même façon sur chaque ordinateur.',
            prompt: 'Enregistrez ce que vous retapez sans cesse et réutilisez-le dans n’importe quelle session.',
            promptBundle: 'Gardez un prompt et ses fichiers ensemble, sous forme de compétence utilisable par vos agents.',
            role: 'Confiez à un agent une seule mission, comme relire ou tester.',
            launchProfile: 'Enregistrez l’agent, le modèle et les réglages que vous aimez, et démarrez votre prochaine session avec.',
            approvalProfile: 'Décidez une fois ce que les agents peuvent faire sans vous demander, partout où ils travaillent.',
        },
        open: { design: 'Ouvrir Design', boards: 'Ouvrir les tableaux', projects: 'Ouvrir les projets', skill: 'Nouvelle compétence', preset: 'Nouveau préréglage', approvals: 'Définir les approbations' },
        publishNotOpen: 'La publication sur Happier Community n’est pas encore ouverte.',
    },
    it: {
        fromHappier: {
            workflow: 'Pronti da eseguire così come sono. Aprine uno per vederne i passaggi o avvialo subito.',
            plugin: 'Fanno già parte di Happier, niente da installare.',
        },
        invite: {
            designSystem: 'Definisci una volta colori, caratteri e componenti, e ogni design li seguirà.',
            designTemplate: 'Descrivi una schermata o una pagina e dalle forma con un agente finché non è tua.',
            asset: 'Tieni icone e immagini in un unico posto. Le illustrazioni sono già in Studio, sotto Inserisci.',
            board: 'Metti attività, esecuzioni e widget fianco a fianco e vedi a colpo d’occhio a che punto sei.',
            widget: 'Descrivi la piccola vista che vorresti nella tua Home e un agente ce la mette.',
            projectSetup: 'Scrivi una volta come si prepara un progetto e partirà allo stesso modo su ogni computer.',
            prompt: 'Salva ciò che continui a riscrivere e riusalo in qualsiasi sessione.',
            promptBundle: 'Tieni insieme un prompt e i file che gli servono, come skill che i tuoi agenti possono usare.',
            role: 'Dai a un agente un solo compito, come revisionare o testare.',
            launchProfile: 'Salva l’agente, il modello e le impostazioni che preferisci e inizia così la prossima sessione.',
            approvalProfile: 'Decidi una volta cosa possono fare gli agenti senza chiederti, ovunque lavorino.',
        },
        open: { design: 'Apri Design', boards: 'Apri bacheche', projects: 'Apri progetti', skill: 'Nuova skill', preset: 'Nuova preimpostazione', approvals: 'Imposta approvazioni' },
        publishNotOpen: 'La pubblicazione su Happier Community non è ancora aperta.',
    },
    ja: {
        fromHappier: {
            workflow: 'そのまま実行できます。開いて手順を見るか、すぐに始められます。',
            plugin: 'はじめからHappierに入っているので、インストールは不要です。',
        },
        invite: {
            designSystem: '色、文字、コンポーネントを一度決めれば、どのデザインもそれに沿います。',
            designTemplate: '画面やページを言葉で伝え、エージェントと一緒に自分のものに仕上げましょう。',
            asset: 'アイコンや画像を一か所にまとめましょう。イラストはStudioの「挿入」にもう入っています。',
            board: 'タスク、実行、ウィジェットを並べて、今の状況をひと目で確かめましょう。',
            widget: 'ホームに欲しい小さな表示を伝えると、エージェントがそこに置いてくれます。',
            projectSetup: 'プロジェクトの準備を一度書いておけば、どのコンピューターでも同じように始められます。',
            prompt: '何度も入力している言葉を保存して、どのセッションでも使いましょう。',
            promptBundle: 'プロンプトと必要なファイルを、エージェントが使えるスキルとしてまとめましょう。',
            role: 'レビューやテストなど、エージェントに一つの役目を任せましょう。',
            launchProfile: '気に入ったエージェント、モデル、設定を保存して、次のセッションをそこから始めましょう。',
            approvalProfile: 'エージェントが確認なしでできることを一度決めて、どこでも使いましょう。',
        },
        open: { design: 'Designを開く', boards: 'ボードを開く', projects: 'プロジェクトを開く', skill: '新しいスキル', preset: '新しいプリセット', approvals: '承認を設定' },
        publishNotOpen: 'Happier Communityへの公開はまだ始まっていません。',
    },
    pl: {
        fromHappier: {
            workflow: 'Gotowe do uruchomienia. Otwórz jeden, aby zobaczyć jego kroki, albo uruchom go od razu.',
            plugin: 'Są już częścią Happier, niczego nie trzeba instalować.',
        },
        invite: {
            designSystem: 'Ustal raz kolory, typografię i komponenty, a każdy projekt będzie się ich trzymał.',
            designTemplate: 'Opisz ekran lub stronę i dopracuj ją z agentem, aż będzie Twoja.',
            asset: 'Trzymaj ikony i obrazy w jednym miejscu. Ilustracje są już w Studio, w menu Wstaw.',
            board: 'Ustaw zadania, uruchomienia i widżety obok siebie i od razu zobacz, jak idzie.',
            widget: 'Opisz mały widok, który chcesz mieć na stronie głównej, a agent go tam umieści.',
            projectSetup: 'Zapisz raz, jak przygotować projekt, a na każdym komputerze ruszy tak samo.',
            prompt: 'Zapisz słowa, które ciągle wpisujesz, i używaj ich w każdej sesji.',
            promptBundle: 'Trzymaj prompt i potrzebne mu pliki razem jako umiejętność, z której skorzystają Twoi agenci.',
            role: 'Daj agentowi jedno zadanie, na przykład przegląd lub testy.',
            launchProfile: 'Zapisz agenta, model i ustawienia, które lubisz, i zacznij z nimi następną sesję.',
            approvalProfile: 'Zdecyduj raz, co agenci mogą robić bez pytania, i używaj tego wszędzie, gdzie pracują.',
        },
        open: { design: 'Otwórz Design', boards: 'Otwórz tablice', projects: 'Otwórz projekty', skill: 'Nowa umiejętność', preset: 'Nowe ustawienie wstępne', approvals: 'Ustaw zatwierdzanie' },
        publishNotOpen: 'Publikowanie w Happier Community nie jest jeszcze dostępne.',
    },
    pt: {
        fromHappier: {
            workflow: 'Prontos para executar como estão. Abra um para ver as etapas ou inicie agora mesmo.',
            plugin: 'Já fazem parte do Happier, nada para instalar.',
        },
        invite: {
            designSystem: 'Defina suas cores, tipografia e componentes uma vez, e todos os designs seguem.',
            designTemplate: 'Descreva uma tela ou página e dê forma a ela com um agente até ficar do seu jeito.',
            asset: 'Guarde seus ícones e imagens em um só lugar. As ilustrações já estão no Studio, em Inserir.',
            board: 'Coloque tarefas, execuções e widgets lado a lado e veja num relance como tudo está.',
            widget: 'Descreva a pequena visualização que você quer no seu início, e um agente a coloca lá.',
            projectSetup: 'Escreva uma vez como um projeto fica pronto, e ele começa igual em qualquer computador.',
            prompt: 'Salve o que você vive digitando e use de novo em qualquer sessão.',
            promptBundle: 'Mantenha um prompt e os arquivos de que ele precisa juntos, como uma habilidade para seus agentes.',
            role: 'Dê a um agente uma só função, como revisar ou testar.',
            launchProfile: 'Salve o agente, o modelo e as configurações de que você gosta e comece a próxima sessão com eles.',
            approvalProfile: 'Decida uma vez o que os agentes podem fazer sem perguntar e use onde quer que trabalhem.',
        },
        open: { design: 'Abrir Design', boards: 'Abrir quadros', projects: 'Abrir projetos', skill: 'Nova habilidade', preset: 'Nova predefinição', approvals: 'Definir aprovações' },
        publishNotOpen: 'A publicação na Happier Community ainda não está aberta.',
    },
    ru: {
        fromHappier: {
            workflow: 'Готовы к запуску. Откройте любой, чтобы увидеть шаги, или запустите сразу.',
            plugin: 'Уже входят в Happier, устанавливать ничего не нужно.',
        },
        invite: {
            designSystem: 'Один раз задайте цвета, шрифты и компоненты, и каждый дизайн будет им следовать.',
            designTemplate: 'Опишите экран или страницу и доведите её вместе с агентом до нужного вида.',
            asset: 'Держите значки и картинки в одном месте. Иллюстрации уже есть в Studio, в меню «Вставить».',
            board: 'Поставьте рядом задачи, запуски и виджеты и сразу видьте, как идут дела.',
            widget: 'Опишите небольшой блок, который хотите видеть на главной, и агент добавит его туда.',
            projectSetup: 'Один раз запишите, как подготовить проект, и он будет запускаться одинаково на любом компьютере.',
            prompt: 'Сохраните то, что постоянно набираете, и используйте в любом сеансе.',
            promptBundle: 'Храните промпт и нужные ему файлы вместе как навык для ваших агентов.',
            role: 'Поручите агенту одно дело, например проверку кода или тестирование.',
            launchProfile: 'Сохраните любимого агента, модель и настройки и начните с ними следующий сеанс.',
            approvalProfile: 'Один раз решите, что агенты могут делать без вопросов, и используйте это везде, где они работают.',
        },
        open: { design: 'Открыть Design', boards: 'Открыть доски', projects: 'Открыть проекты', skill: 'Новый навык', preset: 'Новый набор настроек', approvals: 'Настроить подтверждения' },
        publishNotOpen: 'Публикация в Happier Community пока не открыта.',
    },
    zhHans: {
        fromHappier: {
            workflow: '可以直接运行。打开一个查看步骤，或立即开始。',
            plugin: '已随 Happier 提供，无需安装。',
        },
        invite: {
            designSystem: '颜色、字体和组件只需定一次，每个设计都会遵循。',
            designTemplate: '描述一个界面或页面，和代理一起打磨成你想要的样子。',
            asset: '把图标和图片放在一处。插画已经在 Studio 的“插入”里了。',
            board: '把任务、运行和组件并排放好，一眼看清进展。',
            widget: '说说你想在主页上看到什么小视图，代理会帮你放上去。',
            projectSetup: '把项目的准备步骤写一次，在每台电脑上都能同样启动。',
            prompt: '保存你反复输入的内容，在任何会话中再次使用。',
            promptBundle: '把提示词和所需文件放在一起，做成代理可以使用的技能。',
            role: '让代理专注一件事，例如审查或测试。',
            launchProfile: '保存你喜欢的代理、模型和设置，下次会话直接用它们开始。',
            approvalProfile: '一次决定代理无需询问即可做的事，在它们工作的任何地方都能使用。',
        },
        open: { design: '打开 Design', boards: '打开看板', projects: '打开项目', skill: '新建技能', preset: '新建预设', approvals: '设置审批' },
        publishNotOpen: 'Happier Community 尚未开放发布。',
    },
    zhHant: {
        fromHappier: {
            workflow: '可以直接執行。打開一個查看步驟，或立即開始。',
            plugin: '已隨 Happier 提供，無需安裝。',
        },
        invite: {
            designSystem: '顏色、字型和元件只需定一次，每個設計都會遵循。',
            designTemplate: '描述一個畫面或頁面，和代理一起打磨成你想要的樣子。',
            asset: '把圖示和圖片放在一處。插畫已經在 Studio 的「插入」裡了。',
            board: '把任務、執行和小工具並排放好，一眼看清進展。',
            widget: '說說你想在首頁看到什麼小檢視，代理會幫你放上去。',
            projectSetup: '把專案的準備步驟寫一次，在每台電腦上都能同樣啟動。',
            prompt: '儲存你反覆輸入的內容，在任何工作階段中再次使用。',
            promptBundle: '把提示詞和所需檔案放在一起，做成代理可以使用的技能。',
            role: '讓代理專注一件事，例如審查或測試。',
            launchProfile: '儲存你喜歡的代理、模型和設定，下次工作階段直接用它們開始。',
            approvalProfile: '一次決定代理無需詢問即可做的事，在它們工作的任何地方都能使用。',
        },
        open: { design: '打開 Design', boards: '打開看板', projects: '打開專案', skill: '新增技能', preset: '新增預設', approvals: '設定核准' },
        publishNotOpen: 'Happier Community 尚未開放發佈。',
    },
} satisfies Record<string, StoreStartHereTranslation>;
