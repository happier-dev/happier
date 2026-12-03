const en = {
    title: 'Background tasks',
    description: 'Choose which models generate commit messages, memory hints, session titles, and clean up dictation.',
    searchKeywords: 'background tasks default model commit message memory hints summarizer session title voice dictation cleanup',
    runners: 'Task runners',
    defaultRunner: 'Default runner',
    sessionTitleRunner: 'Session titles',
    voiceCleanupRunner: 'Dictation cleanup',
    sessionTitleInstructions: 'Session title instructions',
    commitMessageRunner: 'Commit messages',
    useDefault: 'Use default runner',
    turnOff: 'Turn off',
    resetToAuto: 'Reset to Auto',
    perMachine: 'Per machine',
    openCredentials: 'Open Credentials',
    off: 'Off',
    runsOnTitle: 'Runs on',
    runsOnDescription: 'The default for every task below. A task can choose its own.',
    tasksTitle: 'Tasks',
    tasksDescription: 'Each task uses the default unless you choose otherwise.',
    instructionsTitle: 'Instructions',
    instructionsDescription: 'Added to the task’s prompt, in your words.',
};

const from = (values: [string, string, string, string, string, string, string, string, string, string, string, string, string, string, string, string, string, string, string, string, string]): typeof en => {
    const [title, description, searchKeywords, runners, defaultRunner, sessionTitleRunner, voiceCleanupRunner, sessionTitleInstructions,
        commitMessageRunner, useDefault, turnOff, resetToAuto, perMachine, openCredentials, off, runsOnTitle, runsOnDescription, tasksTitle, tasksDescription, instructionsTitle, instructionsDescription] = values;
    return { title, description, searchKeywords, runners, defaultRunner, sessionTitleRunner, voiceCleanupRunner, sessionTitleInstructions,
        commitMessageRunner, useDefault, turnOff, resetToAuto, perMachine, openCredentials, off, runsOnTitle, runsOnDescription, tasksTitle, tasksDescription, instructionsTitle, instructionsDescription };
};

export const backgroundTasksTranslations = {
    en,
    ca: from(['Tasques en segon pla', 'Tria els models per als missatges de commit, les pistes de memòria, els títols de sessió i la correcció del dictat.', 'tasques model commit memòria títol dictat', 'Executors de tasques', 'Executor per defecte', 'Títols de sessió', 'Correcció del dictat', 'Instruccions per als títols de sessió', 'Missatges de commit', 'Utilitza l’executor per defecte', 'Desactiva', 'Restableix a Automàtic', 'Per màquina', 'Obre Credencials', 'Desactivat', 'S’executa amb', 'El valor per defecte de cada tasca de sota. Una tasca pot triar el seu.', 'Tasques', 'Cada tasca fa servir el valor per defecte tret que en triïs un altre.', 'Instruccions', 'S’afegeixen a la instrucció de la tasca, amb les teves paraules.']),
    de: from(['Hintergrundaufgaben', 'Wähle die Modelle für Commit-Nachrichten, Gedächtnishinweise, Sitzungstitel und Diktatkorrektur.', 'Hintergrund Aufgaben Modell Commit Gedächtnis Sitzung Titel Diktat', 'Aufgabenausführung', 'Standardausführung', 'Sitzungstitel', 'Diktatkorrektur', 'Anweisungen für Sitzungstitel', 'Commit-Nachrichten', 'Standardausführung verwenden', 'Deaktivieren', 'Auf Auto zurücksetzen', 'Pro Computer', 'Zugangsdaten öffnen', 'Aus', 'Läuft mit', 'Die Vorgabe für jede Aufgabe unten. Eine Aufgabe kann eine eigene wählen.', 'Aufgaben', 'Jede Aufgabe nutzt die Vorgabe, außer du wählst etwas anderes.', 'Anweisungen', 'Werden dem Prompt der Aufgabe hinzugefügt, in deinen Worten.']),
    es: from(['Tareas en segundo plano', 'Elige los modelos para los mensajes de commit, las pistas de memoria, los títulos de sesión y la corrección del dictado.', 'tareas modelo commit memoria título dictado', 'Ejecutores de tareas', 'Ejecutor predeterminado', 'Títulos de sesión', 'Corrección del dictado', 'Instrucciones para los títulos de sesión', 'Mensajes de commit', 'Usar el ejecutor predeterminado', 'Desactivar', 'Restablecer a Automático', 'Por máquina', 'Abrir Credenciales', 'Desactivado', 'Se ejecuta con', 'El valor predeterminado de cada tarea de abajo. Una tarea puede elegir el suyo.', 'Tareas', 'Cada tarea usa el valor predeterminado salvo que elijas otro.', 'Instrucciones', 'Se añaden a la instrucción de la tarea, con tus palabras.']),
    fr: from(['Tâches en arrière-plan', 'Choisissez les modèles pour les messages de commit, les indices de mémoire, les titres de session et la correction de la dictée.', 'tâches modèle commit mémoire titre session dictée', 'Exécuteurs de tâches', 'Exécuteur par défaut', 'Titres de session', 'Correction de la dictée', 'Instructions pour les titres de session', 'Messages de commit', 'Utiliser l’exécuteur par défaut', 'Désactiver', 'Rétablir Auto', 'Par machine', 'Ouvrir les identifiants', 'Désactivé', 'S’exécute avec', 'Le choix par défaut de chaque tâche ci-dessous. Une tâche peut choisir le sien.', 'Tâches', 'Chaque tâche utilise le choix par défaut, sauf si vous en choisissez un autre.', 'Instructions', 'Ajoutées à la consigne de la tâche, avec vos mots.']),
    it: from(['Attività in background', 'Scegli i modelli per i messaggi di commit, i suggerimenti di memoria, i titoli delle sessioni e la correzione della dettatura.', 'attività modello commit memoria titolo sessione dettatura', 'Esecutori delle attività', 'Esecutore predefinito', 'Titoli delle sessioni', 'Correzione della dettatura', 'Istruzioni per i titoli delle sessioni', 'Messaggi di commit', 'Usa l’esecutore predefinito', 'Disattiva', 'Ripristina Auto', 'Per macchina', 'Apri Credenziali', 'Disattivato', 'Esegue con', 'L’impostazione predefinita per ogni attività qui sotto. Un’attività può sceglierne una propria.', 'Attività', 'Ogni attività usa l’impostazione predefinita, a meno che tu non ne scelga un’altra.', 'Istruzioni', 'Aggiunte al prompt dell’attività, con parole tue.']),
    ja: from(['バックグラウンドタスク', 'コミットメッセージ、メモリのヒント、セッションのタイトル、音声入力の修正に使うモデルを選びます。', 'バックグラウンド タスク モデル コミット メモリ タイトル 音声入力', 'タスクの実行方法', '既定の実行方法', 'セッションのタイトル', '音声入力の修正', 'セッションタイトルの指示', 'コミットメッセージ', '既定の実行方法を使用', 'オフにする', '自動に戻す', 'マシンごと', '認証情報を開く', 'オフ', '実行方法', '以下のすべてのタスクの既定です。タスクごとに個別に選べます。', 'タスク', '別のものを選ばない限り、各タスクは既定を使います。', '指示', 'タスクのプロンプトに、あなたの言葉で追加されます。']),
    pl: from(['Zadania w tle', 'Wybierz modele do opisów commitów, wskazówek pamięci, tytułów sesji i korekty dyktowania.', 'zadania model commit pamięć tytuł sesja dyktowanie', 'Wykonawcy zadań', 'Domyślny wykonawca', 'Tytuły sesji', 'Korekta dyktowania', 'Instrukcje dotyczące tytułów sesji', 'Opisy commitów', 'Użyj domyślnego wykonawcy', 'Wyłącz', 'Przywróć tryb automatyczny', 'Dla każdej maszyny', 'Otwórz dane logowania', 'Wyłączone', 'Uruchamiane przez', 'Domyślne ustawienie dla każdego zadania poniżej. Zadanie może wybrać własne.', 'Zadania', 'Każde zadanie używa ustawienia domyślnego, chyba że wybierzesz inne.', 'Instrukcje', 'Dodawane do polecenia zadania, Twoimi słowami.']),
    pt: from(['Tarefas em segundo plano', 'Escolha modelos para mensagens de commit, dicas de memória, títulos de sessão e correção do ditado.', 'tarefas modelo commit memória título sessão ditado', 'Executores de tarefas', 'Executor padrão', 'Títulos de sessão', 'Correção do ditado', 'Instruções para títulos de sessão', 'Mensagens de commit', 'Usar executor padrão', 'Desativar', 'Redefinir para Automático', 'Por máquina', 'Abrir Credenciais', 'Desativado', 'Executa com', 'O padrão para todas as tarefas abaixo. Uma tarefa pode escolher o seu.', 'Tarefas', 'Cada tarefa usa o padrão, a menos que você escolha outro.', 'Instruções', 'Adicionadas ao prompt da tarefa, com suas palavras.']),
    ru: from(['Фоновые задачи', 'Выберите модели для сообщений коммитов, подсказок памяти, заголовков сеансов и правки диктовки.', 'фоновые задачи модель коммит память заголовок сеанс диктовка', 'Исполнители задач', 'Исполнитель по умолчанию', 'Заголовки сеансов', 'Правка диктовки', 'Инструкции для заголовков сеансов', 'Сообщения коммитов', 'Использовать исполнителя по умолчанию', 'Выключить', 'Вернуть автоматический выбор', 'Для каждой машины', 'Открыть учётные данные', 'Выключено', 'Выполняется с помощью', 'Значение по умолчанию для всех задач ниже. Задача может выбрать своё.', 'Задачи', 'Каждая задача использует значение по умолчанию, если вы не выберете другое.', 'Инструкции', 'Добавляются к запросу задачи, вашими словами.']),
    'zh-Hans': from(['后台任务', '选择用于提交信息、记忆提示、会话标题和听写修正的模型。', '后台 任务 模型 提交 记忆 会话 标题 听写', '任务执行器', '默认执行器', '会话标题', '听写修正', '会话标题指令', '提交信息', '使用默认执行器', '关闭', '恢复自动选择', '按计算机设置', '打开凭据', '已关闭', '运行方式', '下面每项任务的默认设置。任务也可以单独选择。', '任务', '除非你另行选择，每项任务都使用默认设置。', '指令', '以你的措辞添加到任务的提示中。']),
    'zh-Hant': from(['背景工作', '選擇用於提交訊息、記憶提示、工作階段標題和聽寫修正的模型。', '背景 工作 模型 提交 記憶 工作階段 標題 聽寫', '工作執行器', '預設執行器', '工作階段標題', '聽寫修正', '工作階段標題指示', '提交訊息', '使用預設執行器', '關閉', '恢復自動選擇', '依電腦設定', '開啟憑證', '已關閉', '執行方式', '下方每項工作的預設設定。工作也可以個別選擇。', '工作', '除非你另行選擇，每項工作都使用預設設定。', '指示', '以你的措辭加入工作的提示中。']),
};
