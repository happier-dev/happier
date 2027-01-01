import type { SupportedLanguage } from '../_all';
import { botStarterQuestionTranslations } from './botStarterQuestionTranslations';

const words = {
    en: ["From a template…", "Start your own Bot from a template. Its memory, sign-ins and Machine stay yours.", "Search Bot templates", "From the Store", "Shared with you", "Templates people on this server gave you a copy of.", "Published as plugins. Each one starts a Bot of your own.", "A template is a Bot, ready to copy", "It brings someone's instructions, skills and face. To share one of yours, open a Bot's ⋯ and choose Give a copy.", "Describe a job or search templates", "Blank bot", "Name it and tell it what to look after", "Describe the job; Happier drafts it with you", "Pick a template to see what it does and make it yours."],
    fr: ["À partir d’un modèle…", "Créez votre propre Bot à partir d’un modèle. Sa mémoire, ses connexions et sa Machine restent à vous.", "Rechercher des modèles de Bot", "Depuis le Store", "Partagés avec vous", "Modèles dont des personnes de ce serveur vous ont donné une copie.", "Publiés comme plugins. Chacun crée votre propre Bot.", "Un modèle est un Bot prêt à copier", "Il apporte les instructions, les compétences et le visage de quelqu’un. Pour partager l’un des vôtres, ouvrez le ⋯ d’un Bot et choisissez Donner une copie.", "Décrivez une tâche ou cherchez un modèle", "Bot vide", "Nommez-le et dites-lui de quoi s’occuper", "Décrivez la tâche ; Happier la rédige avec vous", "Choisissez un modèle pour voir ce qu’il fait et en faire le vôtre."],
    de: ["Aus einer Vorlage…", "Starte deinen eigenen Bot aus einer Vorlage. Gedächtnis, Anmeldungen und Rechner bleiben deine.", "Bot-Vorlagen suchen", "Aus dem Store", "Mit dir geteilt", "Vorlagen, von denen dir Personen auf diesem Server eine Kopie gegeben haben.", "Als Plugins veröffentlicht. Jede startet deinen eigenen Bot.", "Eine Vorlage ist ein Bot zum Kopieren", "Sie bringt Anweisungen, Skills und Gesicht von jemandem mit. Um einen deiner Bots zu teilen, öffne sein ⋯ und wähle Kopie weitergeben.", "Beschreibe eine Aufgabe oder suche Vorlagen", "Leerer Bot", "Gib ihm einen Namen und sag ihm, worum er sich kümmert", "Beschreibe die Aufgabe; Happier entwirft sie mit dir", "Wähle eine Vorlage, um zu sehen, was sie tut, und mach sie zu deiner."],
    es: ["Desde una plantilla…", "Crea tu propio Bot a partir de una plantilla. Su memoria, sus inicios de sesión y su Machine siguen siendo tuyos.", "Buscar plantillas de Bot", "Desde la tienda", "Compartidas contigo", "Plantillas de las que alguien de este servidor te dio una copia.", "Publicadas como plugins. Cada una crea un Bot propio.", "Una plantilla es un Bot listo para copiar", "Trae las instrucciones, habilidades y cara de alguien. Para compartir uno tuyo, abre el ⋯ de un Bot y elige Dar una copia.", "Describe una tarea o busca plantillas", "Bot en blanco", "Ponle nombre y dile de qué ocuparse", "Describe la tarea; Happier la redacta contigo", "Elige una plantilla para ver qué hace y hacerla tuya."],
    it: ["Da un modello…", "Crea il tuo Bot da un modello. Memoria, accessi e Machine restano tuoi.", "Cerca modelli di Bot", "Dallo Store", "Condivisi con te", "Modelli di cui qualcuno su questo server ti ha dato una copia.", "Pubblicati come plugin. Ognuno avvia un Bot tutto tuo.", "Un modello è un Bot pronto da copiare", "Porta con sé istruzioni, skill e volto di qualcuno. Per condividerne uno tuo, apri il ⋯ di un Bot e scegli Dai una copia.", "Descrivi un compito o cerca modelli", "Bot vuoto", "Dagli un nome e digli di cosa occuparsi", "Descrivi il compito; Happier lo scrive con te", "Scegli un modello per vedere cosa fa e farlo tuo."],
    pt: ["A partir de um modelo…", "Cria o teu próprio Bot a partir de um modelo. A memória, as sessões iniciadas e a Machine continuam tuas.", "Pesquisar modelos de Bot", "Da loja", "Partilhados contigo", "Modelos de que alguém neste servidor te deu uma cópia.", "Publicados como plugins. Cada um cria um Bot teu.", "Um modelo é um Bot pronto a copiar", "Traz as instruções, competências e cara de alguém. Para partilhar um dos teus, abre o ⋯ de um Bot e escolhe Dar uma cópia.", "Descreve uma tarefa ou pesquisa modelos", "Bot em branco", "Dá-lhe um nome e diz-lhe do que tratar", "Descreve a tarefa; o Happier redige-a contigo", "Escolhe um modelo para ver o que faz e torná-lo teu."],
    ca: ["Des d’una plantilla…", "Crea el teu propi Bot a partir d’una plantilla. La memòria, els inicis de sessió i la Machine continuen sent teus.", "Cerca plantilles de Bot", "Des de la botiga", "Compartides amb tu", "Plantilles de les quals algú d’aquest servidor t’ha donat una còpia.", "Publicades com a plugins. Cadascuna crea un Bot teu.", "Una plantilla és un Bot a punt per copiar", "Porta les instruccions, habilitats i cara d’algú. Per compartir-ne un de teu, obre el ⋯ d’un Bot i tria Dona una còpia.", "Descriu una tasca o cerca plantilles", "Bot en blanc", "Posa-li nom i digues-li de què s’ha d’ocupar", "Descriu la tasca; Happier la redacta amb tu", "Tria una plantilla per veure què fa i fer-la teva."],
    ja: ["テンプレートから…", "テンプレートから自分のBotを始めます。記憶、サインイン、Machineはあなたのものです。", "Botテンプレートを検索", "ストアから", "共有されたテンプレート", "このサーバーの人からコピーを受け取ったテンプレートです。", "プラグインとして公開されています。それぞれ自分専用のBotを作成します。", "テンプレートはコピーできるBotです", "誰かの指示、スキル、顔がそろっています。自分のBotを共有するには、Botの⋯から「コピーを渡す」を選びます。", "仕事を説明するか、テンプレートを検索", "空のBot", "名前を付けて、何を見守るか伝えます", "仕事を説明すると、Happierが一緒に下書きします", "テンプレートを選ぶと、何をするかを確認して自分のものにできます。"],
    ru: ["Из шаблона…", "Создайте своего Бота из шаблона. Память, входы и Machine остаются вашими.", "Поиск шаблонов Бота", "Из магазина", "Доступные вам", "Шаблоны, копию которых вам дали люди на этом сервере.", "Опубликованы как плагины. Каждый создаёт вашего собственного Бота.", "Шаблон — это Бот, готовый к копированию", "Он приносит чьи-то инструкции, навыки и лицо. Чтобы поделиться своим, откройте ⋯ Бота и выберите «Дать копию».", "Опишите задачу или найдите шаблон", "Пустой бот", "Назовите его и скажите, за чем следить", "Опишите задачу — Happier составит её вместе с вами", "Выберите шаблон, чтобы увидеть, что он делает, и сделать его своим."],
    pl: ["Z szablonu…", "Utwórz własnego Bota z szablonu. Pamięć, logowania i Machine zostają Twoje.", "Szukaj szablonów Bota", "Ze sklepu", "Udostępnione Tobie", "Szablony, których kopię dały Ci osoby na tym serwerze.", "Opublikowane jako wtyczki. Każdy tworzy Twojego własnego Bota.", "Szablon to Bot gotowy do skopiowania", "Zawiera czyjeś instrukcje, umiejętności i twarz. Aby udostępnić swojego, otwórz ⋯ Bota i wybierz Przekaż kopię.", "Opisz zadanie lub wyszukaj szablony", "Pusty bot", "Nazwij go i powiedz, czym ma się zajmować", "Opisz zadanie; Happier przygotuje je z Tobą", "Wybierz szablon, aby zobaczyć, co robi, i zrobić go swoim."],
    'zh-Hans': ["从模板创建…", "从模板创建你自己的 Bot。它的记忆、登录和 Machine 都归你。", "搜索 Bot 模板", "来自商店", "与你共享", "此服务器上的人给你的模板副本。", "以插件形式发布。每个都会创建你自己的 Bot。", "模板是可以复制的 Bot", "它带有别人的指令、技能和面孔。要分享你的 Bot，打开它的 ⋯ 并选择“提供副本”。", "描述一项工作或搜索模板", "空白 Bot", "给它命名，并告诉它要照看什么", "描述工作，Happier 和你一起起草", "选择一个模板，看看它做什么并变成你自己的。"],
    'zh-Hant': ["從範本建立…", "從範本建立你自己的 Bot。它的記憶、登入和 Machine 都歸你。", "搜尋 Bot 範本", "來自商店", "與你分享", "此伺服器上的人給你的範本副本。", "以外掛形式發佈。每個都會建立你自己的 Bot。", "範本是可以複製的 Bot", "它帶有別人的指令、技能和面孔。要分享你的 Bot，打開它的 ⋯ 並選擇「提供副本」。", "描述一項工作或搜尋範本", "空白 Bot", "給它命名，並告訴它要照看什麼", "描述工作，Happier 和你一起起草", "選擇一個範本，看看它做什麼並變成你自己的。"],
} as const satisfies Record<SupportedLanguage, readonly string[]>;

const ASK_HAPPIER_WORDS_HINT: Record<SupportedLanguage, string> = {
    "en": "Takes your words along",
    "fr": "Reprend vos mots",
    "de": "Nimmt deine Worte mit",
    "es": "Se lleva tus palabras",
    "it": "Porta con sé le tue parole",
    "pt": "Leva as tuas palavras",
    "ca": "S’emporta les teves paraules",
    "ja": "書いた言葉を引き継ぎます",
    "ru": "Возьмёт ваши слова с собой",
    "pl": "Zabierze twoje słowa ze sobą",
    "zh-Hans": "带上你写的话",
    "zh-Hant": "帶上你寫的話"
};

export function botStoreTranslations(language: SupportedLanguage) {
    const [fromTemplate, storeDescription, storeSearch, fromStore, sharedWithYou, sharedWithYouDescription, fromStoreDescription, sharedEmptyTitle, sharedEmptyBody,
        newBotSearch, blankBot, blankBotHint, askHappierHint, newBotIdle] = words[language];
    const setup = SETUP[language];
    return { storeTitle: STORE_TITLE[language], fromHappier: FROM_HAPPIER[language] ?? 'From Happier', fromHappierDescription: FROM_HAPPIER_DESCRIPTION[language], automationOff: AUTOMATION_OFF[language],
        memoryUpdated: MEMORY_UPDATED[language][0], memoryChanges: memoryChanges(language),
        automationDraftTitle: AUTOMATION_DRAFT[language].title, automationDraftProposed: AUTOMATION_DRAFT[language].proposed,
        automationDraftOff: AUTOMATION_DRAFT[language].off, automationDraftState: AUTOMATION_DRAFT[language].state,
        automationDraftOffUntilOn: AUTOMATION_DRAFT[language].offUntilOn, automationDraftNothingRuns: AUTOMATION_DRAFT[language].nothingRuns, fromTemplate, storeDescription, storeSearch, fromStore, sharedWithYou, sharedWithYouDescription, fromStoreDescription, sharedEmptyTitle, sharedEmptyBody,
        newBotSearch, blankBot, blankBotHint, askHappierHint, askHappierWordsHint: ASK_HAPPIER_WORDS_HINT[language], newBotIdle,
        newGroup: 'New group with Bots…', roomWhenMentioned: 'When mentioned', roomEveryMessage: 'To every message',
        roomWhenMentionedBody: 'The Bot answers when you @-mention it.',
        roomEveryMessageBody: 'The Bot answers each message a person posts.',
        setupCanUse: ({ name }: { name: string }) => setup.canUse.replace('{name}', () => name),
        setupConnect: ({ name }: { name: string }) => setup.connect.replace('{name}', () => name),
        setupInstall: ({ name }: { name: string }) => setup.install.replace('{name}', () => name),
        setupCanUseNow: setup.canUseNow,
        setupCanUseDescribed: ({ name }: { name: string }) => setup.canUseDescribed.replace('{name}', () => name),
        setupTurnOnNamed: ({ name }: { name: string }) => setup.turnOnNamed.replace('{name}', () => name),
        setupStarter: botStarterQuestionTranslations(language),
        setupCountForLater: ({ count }: { count: number }) => setup.countForLater.replace('{count}', () => String(count)),
        setupThingsForLater: ({ count }: { count: number }) => setup.thingsForLater.replace('{count}', () => String(count)),
        setupFirstTime: ({ date }: { date: string }) => setup.firstTime.replace('{date}', () => date),
        setupFirstTimeOff: ({ date }: { date: string }) => setup.firstTimeOff.replace('{date}', () => date),
        setupTurnOn: setup.turnOn,
        setupPartlyOn: setup.partlyOn,
        setupSeeThem: setup.seeThem,
        setupOffUntilOn: setup.offUntilOn,
        setupNotChecked: setup.notChecked,
        cancelAsk: 'Cancel ask', askAlreadyDelivered: 'The Bot has already received this ask.', finishSetup: 'Finish setting up' };
}

/** The Store's Bots page as a destination: named for what it lists, so it is never confused with the Bots roster beside it. */
const STORE_TITLE: Record<SupportedLanguage, string> = {
    en: 'Bot templates', fr: 'Modèles de Bot', de: 'Bot-Vorlagen', es: 'Plantillas de Bot', it: 'Modelli di Bot', pt: 'Modelos de Bot',
    ca: 'Plantilles de Bot', ja: 'Botテンプレート', ru: 'Шаблоны Бота', pl: 'Szablony Bota', 'zh-Hans': 'Bot 模板', 'zh-Hant': 'Bot 範本',
};

const FROM_HAPPIER: Partial<Record<SupportedLanguage, string>> = {
    fr: 'Par Happier', de: 'Von Happier', es: 'De Happier', it: 'Da Happier', pt: 'Da Happier',
    ca: 'De Happier', ja: 'Happier 提供', ru: 'От Happier', pl: 'Od Happier',
    'zh-Hans': '来自 Happier', 'zh-Hant': '來自 Happier',
};

/** Under From Happier on Store › Bots (lab session-orchestration G1): what each of these templates gives you. */
const FROM_HAPPIER_DESCRIPTION: Record<SupportedLanguage, string> = {
    en: 'Ready-made jobs. Each starts a Bot of your own; anything it would do on a schedule starts off.',
    fr: 'Des tâches prêtes à l’emploi. Chacune crée votre propre Bot ; tout ce qu’il ferait selon un horaire démarre désactivé.',
    de: 'Fertige Aufgaben. Jede startet deinen eigenen Bot; alles, was er nach Zeitplan tun würde, ist zunächst aus.',
    es: 'Trabajos listos para usar. Cada uno crea un Bot propio; todo lo que haría según un horario empieza desactivado.',
    it: 'Lavori già pronti. Ognuno avvia un Bot tutto tuo; tutto ciò che farebbe secondo un orario parte disattivato.',
    pt: 'Tarefas prontas a usar. Cada uma cria um Bot teu; tudo o que faria segundo um horário começa desativado.',
    ca: 'Feines a punt. Cadascuna crea un Bot propi; tot el que faria segons un horari comença desactivat.',
    ja: 'すぐに使える仕事。それぞれが自分のBotを始めます。スケジュールで行う処理は最初はオフです。',
    ru: 'Готовые задачи. Каждая создаёт вашего собственного Бота; всё, что он делал бы по расписанию, сначала выключено.',
    pl: 'Gotowe zadania. Każde tworzy Twojego własnego Bota; wszystko, co robiłby według harmonogramu, startuje wyłączone.',
    'zh-Hans': '现成的任务。每个都会创建你自己的 Bot；它按计划要做的事情一开始都是关闭的。',
    'zh-Hant': '現成的任務。每個都會建立你自己的 Bot；它按排程要做的事情一開始都是關閉的。',
};

/** The Automation a Bot drafts in chat (lab session-orchestration A5): proposed, off, and what turning it on starts. */
const AUTOMATION_DRAFT: Record<SupportedLanguage, Readonly<{ title: string; proposed: string; off: string; state: string;
    offUntilOn: string; nothingRuns: string }>> = {
    en: { title: 'Automation', proposed: 'proposed', off: 'off', state: 'State', offUntilOn: 'Off until you turn it on', nothingRuns: 'Nothing runs until you turn it on' },
    fr: { title: 'Automatisation', proposed: 'proposée', off: 'désactivée', state: 'État', offUntilOn: 'Désactivée tant que vous ne l’activez pas', nothingRuns: 'Rien ne s’exécute tant que vous ne l’activez pas' },
    de: { title: 'Automatisierung', proposed: 'vorgeschlagen', off: 'aus', state: 'Status', offUntilOn: 'Aus, bis du sie einschaltest', nothingRuns: 'Nichts läuft, bis du sie einschaltest' },
    es: { title: 'Automatización', proposed: 'propuesta', off: 'desactivada', state: 'Estado', offUntilOn: 'Desactivada hasta que la actives', nothingRuns: 'Nada se ejecuta hasta que la actives' },
    it: { title: 'Automazione', proposed: 'proposta', off: 'disattivata', state: 'Stato', offUntilOn: 'Disattivata finché non la attivi', nothingRuns: 'Non parte nulla finché non la attivi' },
    pt: { title: 'Automação', proposed: 'proposta', off: 'desativada', state: 'Estado', offUntilOn: 'Desativada até a ativares', nothingRuns: 'Nada corre até a ativares' },
    ca: { title: 'Automatització', proposed: 'proposada', off: 'desactivada', state: 'Estat', offUntilOn: 'Desactivada fins que l’activis', nothingRuns: 'No s’executa res fins que l’activis' },
    ja: { title: '自動化', proposed: '提案', off: 'オフ', state: '状態', offUntilOn: 'オンにするまでオフ', nothingRuns: 'オンにするまで何も実行されません' },
    ru: { title: 'Автоматизация', proposed: 'предложена', off: 'выключена', state: 'Состояние', offUntilOn: 'Выключена, пока вы её не включите', nothingRuns: 'Ничего не запустится, пока вы её не включите' },
    pl: { title: 'Automatyzacja', proposed: 'proponowana', off: 'wyłączona', state: 'Stan', offUntilOn: 'Wyłączona, dopóki jej nie włączysz', nothingRuns: 'Nic nie uruchomi się, dopóki jej nie włączysz' },
    'zh-Hans': { title: '自动化', proposed: '建议', off: '关闭', state: '状态', offUntilOn: '在你开启前保持关闭', nothingRuns: '在你开启前不会运行任何内容' },
    'zh-Hant': { title: '自動化', proposed: '建議', off: '關閉', state: '狀態', offUntilOn: '在你開啟前保持關閉', nothingRuns: '在你開啟前不會執行任何內容' },
};

/** What a new Bot asks for in its conversation, one thing at a time, and what was put off (lab agents-at-work-1227, story 5). It speaks for itself. */
const SETUP: Record<SupportedLanguage, Readonly<Record<'canUse' | 'canUseDescribed' | 'turnOnNamed' | 'countForLater' | 'connect' | 'install' | 'turnOn' | 'partlyOn' | 'canUseNow' | 'thingsForLater' | 'seeThem' | 'firstTime' | 'firstTimeOff' | 'offUntilOn' | 'notChecked', string>>> = {
    en: { canUse: 'Can I use {name}?', canUseDescribed: '{name}: can I use it?', turnOnNamed: 'Turn on “{name}”?', countForLater: '{count} for later', connect: 'Connect {name}', install: 'Install {name}', turnOn: 'Turn on', partlyOn: 'Partly on', canUseNow: 'I can use it now', thingsForLater: '{count} things for later', seeThem: 'See them', firstTime: 'First time {date}', firstTimeOff: 'First time {date}. It’s off until you turn it on.', offUntilOn: 'It’s off until you turn it on.', notChecked: 'This couldn’t be checked.' },
    fr: { canUse: 'Puis-je utiliser {name} ?', canUseDescribed: '{name} : puis-je m’en servir ?', turnOnNamed: 'Activer « {name} » ?', countForLater: '{count} pour plus tard', connect: 'Connecter {name}', install: 'Installer {name}', turnOn: 'Activer', partlyOn: 'Partiellement activé', canUseNow: 'je peux m’en servir', thingsForLater: '{count} choses pour plus tard', seeThem: 'Les voir', firstTime: 'Première fois : {date}', firstTimeOff: 'Première fois : {date}. C’est désactivé tant que vous ne l’activez pas.', offUntilOn: 'C’est désactivé tant que vous ne l’activez pas.', notChecked: 'Impossible de le vérifier.' },
    de: { canUse: 'Darf ich {name} benutzen?', canUseDescribed: '{name}: Darf ich das benutzen?', turnOnNamed: '„{name}“ einschalten?', countForLater: '{count} für später', connect: '{name} verbinden', install: '{name} installieren', turnOn: 'Einschalten', partlyOn: 'Teilweise eingeschaltet', canUseNow: 'Kann ich jetzt benutzen', thingsForLater: '{count} Dinge für später', seeThem: 'Ansehen', firstTime: 'Zum ersten Mal am {date}', firstTimeOff: 'Zum ersten Mal am {date}. Es ist aus, bis du es einschaltest.', offUntilOn: 'Es ist aus, bis du es einschaltest.', notChecked: 'Das ließ sich nicht prüfen.' },
    es: { canUse: '¿Puedo usar {name}?', canUseDescribed: '{name}: ¿puedo usarlo?', turnOnNamed: '¿Activar «{name}»?', countForLater: '{count} para más tarde', connect: 'Conectar {name}', install: 'Instalar {name}', turnOn: 'Activar', partlyOn: 'Activado en parte', canUseNow: 'ya puedo usarlo', thingsForLater: '{count} cosas para más tarde', seeThem: 'Verlas', firstTime: 'Primera vez: {date}', firstTimeOff: 'Primera vez: {date}. Está desactivado hasta que lo actives.', offUntilOn: 'Está desactivado hasta que lo actives.', notChecked: 'No se ha podido comprobar.' },
    it: { canUse: 'Posso usare {name}?', canUseDescribed: '{name}: posso usarlo?', turnOnNamed: 'Attivare «{name}»?', countForLater: '{count} per dopo', connect: 'Collega {name}', install: 'Installa {name}', turnOn: 'Attiva', partlyOn: 'Attivo in parte', canUseNow: 'ora posso usarlo', thingsForLater: '{count} cose per dopo', seeThem: 'Vedile', firstTime: 'Prima volta: {date}', firstTimeOff: 'Prima volta: {date}. È disattivato finché non lo attivi.', offUntilOn: 'È disattivato finché non lo attivi.', notChecked: 'Non è stato possibile verificarlo.' },
    pt: { canUse: 'Posso usar {name}?', canUseDescribed: '{name}: posso usar?', turnOnNamed: 'Ativar “{name}”?', countForLater: '{count} para mais tarde', connect: 'Ligar {name}', install: 'Instalar {name}', turnOn: 'Ativar', partlyOn: 'Ativado em parte', canUseNow: 'já posso usar', thingsForLater: '{count} coisas para mais tarde', seeThem: 'Ver', firstTime: 'Primeira vez: {date}', firstTimeOff: 'Primeira vez: {date}. Está desativado até o ativares.', offUntilOn: 'Está desativado até o ativares.', notChecked: 'Não foi possível verificar.' },
    ca: { canUse: 'Puc fer servir {name}?', canUseDescribed: '{name}: puc fer-ho servir?', turnOnNamed: 'Activar «{name}»?', countForLater: '{count} per a més tard', connect: 'Connecta {name}', install: 'Instal·la {name}', turnOn: 'Activa', partlyOn: 'Activat en part', canUseNow: 'ja ho puc fer servir', thingsForLater: '{count} coses per a més tard', seeThem: 'Mostra-les', firstTime: 'Primera vegada: {date}', firstTimeOff: 'Primera vegada: {date}. Està desactivat fins que l’activis.', offUntilOn: 'Està desactivat fins que l’activis.', notChecked: 'No s’ha pogut comprovar.' },
    ja: { canUse: '{name}を使ってもいいですか？', canUseDescribed: '{name}：使ってもいいですか？', turnOnNamed: '「{name}」をオンにしますか？', countForLater: 'あとで {count} 件', connect: '{name}を接続', install: '{name}をインストール', turnOn: 'オンにする', partlyOn: '一部だけオン', canUseNow: '使えるようになりました', thingsForLater: 'あとで行うこと {count} 件', seeThem: '見る', firstTime: '初回：{date}', firstTimeOff: '初回は{date}です。オンにするまでオフのままです。', offUntilOn: 'オンにするまでオフのままです。', notChecked: '確認できませんでした。' },
    ru: { canUse: 'Можно мне использовать {name}?', canUseDescribed: '{name}: можно мне этим пользоваться?', turnOnNamed: 'Включить «{name}»?', countForLater: 'На потом: {count}', connect: 'Подключить {name}', install: 'Установить {name}', turnOn: 'Включить', partlyOn: 'Включено частично', canUseNow: 'теперь могу пользоваться', thingsForLater: 'Отложено на потом: {count}', seeThem: 'Показать', firstTime: 'Первый раз: {date}', firstTimeOff: 'Первый раз: {date}. Выключено, пока вы не включите.', offUntilOn: 'Выключено, пока вы не включите.', notChecked: 'Не удалось проверить.' },
    pl: { canUse: 'Czy mogę używać {name}?', canUseDescribed: '{name}: czy mogę z tego korzystać?', turnOnNamed: 'Włączyć „{name}”?', countForLater: 'Na później: {count}', connect: 'Połącz {name}', install: 'Zainstaluj {name}', turnOn: 'Włącz', partlyOn: 'Częściowo włączone', canUseNow: 'mogę już z tego korzystać', thingsForLater: 'Rzeczy na później: {count}', seeThem: 'Pokaż', firstTime: 'Pierwszy raz: {date}', firstTimeOff: 'Pierwszy raz: {date}. Wyłączone, dopóki tego nie włączysz.', offUntilOn: 'Wyłączone, dopóki tego nie włączysz.', notChecked: 'Nie udało się tego sprawdzić.' },
    'zh-Hans': { canUse: '我可以使用 {name} 吗？', canUseDescribed: '{name}：我可以使用吗？', turnOnNamed: '开启“{name}”？', countForLater: '{count} 件待稍后处理', connect: '连接 {name}', install: '安装 {name}', turnOn: '开启', partlyOn: '部分开启', canUseNow: '现在可以使用了', thingsForLater: '{count} 件稍后处理的事', seeThem: '查看', firstTime: '首次：{date}', firstTimeOff: '首次：{date}。在你开启前保持关闭。', offUntilOn: '在你开启前保持关闭。', notChecked: '无法检查。' },
    'zh-Hant': { canUse: '我可以使用 {name} 嗎？', canUseDescribed: '{name}：我可以使用嗎？', turnOnNamed: '開啟「{name}」？', countForLater: '{count} 件待稍後處理', connect: '連接 {name}', install: '安裝 {name}', turnOn: '開啟', partlyOn: '部分開啟', canUseNow: '現在可以使用了', thingsForLater: '{count} 件稍後處理的事', seeThem: '查看', firstTime: '首次：{date}', firstTimeOff: '首次：{date}。在你開啟前保持關閉。', offUntilOn: '在你開啟前保持關閉。', notChecked: '無法檢查。' },
};

/** A Bot's memory receipt in its transcript (lab session-orchestration M1): "Memory updated · 2 added, 1 changed". */
const MEMORY_UPDATED: Record<SupportedLanguage, readonly [string, string, string, string]> = {
    en: ['Memory updated', '{n} added', '{n} changed', '{n} removed'],
    fr: ['Mémoire mise à jour', '{n} ajouté(s)', '{n} modifié(s)', '{n} retiré(s)'],
    de: ['Gedächtnis aktualisiert', '{n} hinzugefügt', '{n} geändert', '{n} entfernt'],
    es: ['Memoria actualizada', '{n} añadido(s)', '{n} cambiado(s)', '{n} quitado(s)'],
    it: ['Memoria aggiornata', '{n} aggiunti', '{n} modificati', '{n} rimossi'],
    pt: ['Memória atualizada', '{n} adicionado(s)', '{n} alterado(s)', '{n} removido(s)'],
    ca: ['Memòria actualitzada', '{n} afegit(s)', '{n} canviat(s)', '{n} eliminat(s)'],
    ja: ['記憶を更新しました', '{n}件追加', '{n}件変更', '{n}件削除'],
    ru: ['Память обновлена', 'добавлено: {n}', 'изменено: {n}', 'удалено: {n}'],
    pl: ['Pamięć zaktualizowana', 'dodano: {n}', 'zmieniono: {n}', 'usunięto: {n}'],
    'zh-Hans': ['记忆已更新', '新增 {n} 条', '修改 {n} 条', '移除 {n} 条'],
    'zh-Hant': ['記憶已更新', '新增 {n} 條', '修改 {n} 條', '移除 {n} 條'],
};

function memoryChanges(language: SupportedLanguage) {
    const [, added, changed, removed] = MEMORY_UPDATED[language];
    return ({ added: a, changed: c, removed: r }: { added: number; changed: number; removed: number }) =>
        [[a, added], [c, changed], [r, removed]].filter(([count]) => Number(count) > 0)
            .map(([count, words]) => String(words).replace('{n}', String(count))).join(', ');
}

/** A template's automations arrive paused: the card says so beside what the Bot needs (lab session-orchestration G1). */
const AUTOMATION_OFF: Record<SupportedLanguage, string> = {
    en: 'Automation off', fr: 'Automatisation désactivée', de: 'Automatisierung aus', es: 'Automatización desactivada',
    it: 'Automazione disattivata', pt: 'Automação desativada', ca: 'Automatització desactivada', ja: '自動化はオフ',
    ru: 'Автоматизация выключена', pl: 'Automatyzacja wyłączona', 'zh-Hans': '自动化已关闭', 'zh-Hant': '自動化已關閉',
};
