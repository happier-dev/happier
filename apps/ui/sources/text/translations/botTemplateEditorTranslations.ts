import type { SupportedLanguage } from '../_all';

type Count = { count: number };

const releaseVersionRequired = {
    en: 'Use a higher version number to share this template.',
    fr: 'Utilisez un numéro de version supérieur pour partager ce modèle.',
    de: 'Verwende eine höhere Versionsnummer, um diese Vorlage zu teilen.',
    es: 'Usa un número de versión superior para compartir esta plantilla.',
    it: 'Usa un numero di versione più alto per condividere questo modello.',
    pt: 'Usa um número de versão superior para partilhar este modelo.',
    ca: 'Fes servir un número de versió superior per compartir aquesta plantilla.',
    ja: 'このテンプレートを共有するには、より大きいバージョン番号を指定してください。',
    ru: 'Чтобы поделиться шаблоном, укажите более высокий номер версии.',
    pl: 'Użyj wyższego numeru wersji, aby udostępnić ten szablon.',
    'zh-Hans': '请使用更高的版本号来分享此模板。',
    'zh-Hant': '請使用更高的版本號碼來分享此範本。',
} satisfies Record<SupportedLanguage, string>;

const personalFacts = {
    en: ({ count }: Count) => `${count} ${count === 1 ? 'fact' : 'facts'} about you`,
    fr: ({ count }: Count) => `${count} ${count === 1 ? 'fait' : 'faits'} vous concernant`,
    de: ({ count }: Count) => `${count} ${count === 1 ? 'Fakt' : 'Fakten'} über dich`,
    es: ({ count }: Count) => `${count} ${count === 1 ? 'dato' : 'datos'} sobre ti`,
    it: ({ count }: Count) => `${count} ${count === 1 ? 'dato' : 'dati'} su di te`,
    pt: ({ count }: Count) => `${count} ${count === 1 ? 'dado' : 'dados'} sobre ti`,
    ca: ({ count }: Count) => `${count} ${count === 1 ? 'dada' : 'dades'} sobre tu`,
    ja: ({ count }: Count) => `あなたについての事実 ${count}件`,
    ru: ({ count }: Count) => `${count} ${count % 10 === 1 && count % 100 !== 11 ? 'факт' : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14) ? 'факта' : 'фактов'} о вас`,
    pl: ({ count }: Count) => `${count} ${count === 1 ? 'fakt' : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14) ? 'fakty' : 'faktów'} o Tobie`,
    'zh-Hans': ({ count }: Count) => `${count} 条关于你的信息`,
    'zh-Hant': ({ count }: Count) => `${count} 則關於你的資訊`,
} satisfies Record<SupportedLanguage, (params: Count) => string>;

const catalogs = {
    en: ['The source Machine’s catalog is unavailable. Existing needs stay editable.', 'No definitions are available to add.'],
    fr: ['Le catalogue de la machine source est indisponible. Les besoins existants restent modifiables.', 'Aucune définition disponible à ajouter.'],
    de: ['Der Katalog des Quellrechners ist nicht verfügbar. Bestehende Anforderungen bleiben bearbeitbar.', 'Keine Definitionen zum Hinzufügen verfügbar.'],
    es: ['El catálogo de la máquina de origen no está disponible. Los requisitos existentes se pueden editar.', 'No hay definiciones disponibles para añadir.'],
    it: ['Il catalogo della macchina originale non è disponibile. I requisiti esistenti restano modificabili.', 'Nessuna definizione disponibile da aggiungere.'],
    pt: ['O catálogo da máquina de origem está indisponível. Os requisitos existentes continuam editáveis.', 'Não há definições disponíveis para adicionar.'],
    ca: ['El catàleg de la màquina d’origen no està disponible. Els requisits existents es poden editar.', 'No hi ha definicions disponibles per afegir.'],
    ja: ['元のマシンのカタログを利用できません。既存の要件は編集できます。', '追加できる定義はありません。'],
    ru: ['Каталог исходного компьютера недоступен. Существующие требования можно редактировать.', 'Нет доступных определений для добавления.'],
    pl: ['Katalog komputera źródłowego jest niedostępny. Istniejące wymagania można edytować.', 'Brak definicji do dodania.'],
    'zh-Hans': ['源机器的目录不可用。现有需求仍可编辑。', '没有可添加的定义。'],
    'zh-Hant': ['來源機器的目錄無法使用。現有需求仍可編輯。', '沒有可新增的定義。'],
} satisfies Record<SupportedLanguage, readonly [string, string]>;

type Name = { name: string };

/** The Starts as group: the Role a copy runs as, its suggested Agent and model, and its tools. */
const startsAs = {
    en: { startsAs: 'Starts as', startsAsDescription: 'The Role it runs as, its Agent and model, and its tools. The same fields as a preset; people can change them when they set it up.', role: 'Role', roleGeneralCopy: ({ name }: Name) => `${name} · a general copy of its instructions`, agentAndModel: 'Agent and model', aSuggestion: 'A suggestion', generalCopyDetail: 'general copy', roleAdds: ({ name }: Name) => `Adds “${name}” to your Roles`, roleSaved: ({ name }: Name) => `“${name}” and its preset are already saved; Create uses them again`, skillCount: ({ count }: Count) => `${count} ${count === 1 ? 'skill' : 'skills'}` },
    fr: { startsAs: 'Démarre en tant que', startsAsDescription: 'Le rôle qu’il endosse, son agent et son modèle, et ses outils. Les mêmes champs qu’un préréglage ; chacun peut les modifier lors de la configuration.', role: 'Rôle', roleGeneralCopy: ({ name }: Name) => `${name} · une copie générale de ses instructions`, agentAndModel: 'Agent et modèle', aSuggestion: 'Une suggestion', generalCopyDetail: 'copie générale', roleAdds: ({ name }: Name) => `Ajoute « ${name} » à vos rôles`, roleSaved: ({ name }: Name) => `« ${name} » et son préréglage sont déjà enregistrés ; Créer les réutilise`, skillCount: ({ count }: Count) => `${count} ${count === 1 ? 'compétence' : 'compétences'}` },
    de: { startsAs: 'Startet als', startsAsDescription: 'Die Rolle, in der es läuft, sein Agent und Modell und seine Werkzeuge. Dieselben Felder wie bei einer Vorlage; man kann sie bei der Einrichtung ändern.', role: 'Rolle', roleGeneralCopy: ({ name }: Name) => `${name} · eine allgemeine Kopie seiner Anweisungen`, agentAndModel: 'Agent und Modell', aSuggestion: 'Ein Vorschlag', generalCopyDetail: 'allgemeine Kopie', roleAdds: ({ name }: Name) => `Fügt „${name}“ zu deinen Rollen hinzu`, roleSaved: ({ name }: Name) => `„${name}“ und seine Vorlage sind schon gespeichert; Erstellen verwendet sie erneut`, skillCount: ({ count }: Count) => `${count} ${count === 1 ? 'Fähigkeit' : 'Fähigkeiten'}` },
    es: { startsAs: 'Empieza como', startsAsDescription: 'El rol con el que funciona, su agente y modelo, y sus herramientas. Los mismos campos que un preajuste; cada persona puede cambiarlos al configurarlo.', role: 'Rol', roleGeneralCopy: ({ name }: Name) => `${name} · una copia general de sus instrucciones`, agentAndModel: 'Agente y modelo', aSuggestion: 'Una sugerencia', generalCopyDetail: 'copia general', roleAdds: ({ name }: Name) => `Añade «${name}» a tus roles`, roleSaved: ({ name }: Name) => `«${name}» y su preajuste ya están guardados; Crear los vuelve a usar`, skillCount: ({ count }: Count) => `${count} ${count === 1 ? 'habilidad' : 'habilidades'}` },
    it: { startsAs: 'Inizia come', startsAsDescription: 'Il ruolo con cui funziona, il suo agente e modello e i suoi strumenti. Gli stessi campi di un preset; chiunque può cambiarli durante la configurazione.', role: 'Ruolo', roleGeneralCopy: ({ name }: Name) => `${name} · una copia generale delle sue istruzioni`, agentAndModel: 'Agente e modello', aSuggestion: 'Un suggerimento', generalCopyDetail: 'copia generale', roleAdds: ({ name }: Name) => `Aggiunge «${name}» ai tuoi ruoli`, roleSaved: ({ name }: Name) => `«${name}» e il suo preset sono già salvati; Crea li riutilizza`, skillCount: ({ count }: Count) => `${count} ${count === 1 ? 'competenza' : 'competenze'}` },
    pt: { startsAs: 'Começa como', startsAsDescription: 'O papel com que funciona, o seu agente e modelo e as suas ferramentas. Os mesmos campos de uma predefinição; cada pessoa pode alterá-los ao configurar.', role: 'Papel', roleGeneralCopy: ({ name }: Name) => `${name} · uma cópia geral das suas instruções`, agentAndModel: 'Agente e modelo', aSuggestion: 'Uma sugestão', generalCopyDetail: 'cópia geral', roleAdds: ({ name }: Name) => `Adiciona «${name}» aos teus papéis`, roleSaved: ({ name }: Name) => `«${name}» e a sua predefinição já estão guardados; Criar volta a usá-los`, skillCount: ({ count }: Count) => `${count} ${count === 1 ? 'competência' : 'competências'}` },
    ca: { startsAs: 'Comença com a', startsAsDescription: 'El rol amb què funciona, el seu agent i model, i les seves eines. Els mateixos camps que un preajust; cadascú els pot canviar en configurar-lo.', role: 'Rol', roleGeneralCopy: ({ name }: Name) => `${name} · una còpia general de les seves instruccions`, agentAndModel: 'Agent i model', aSuggestion: 'Un suggeriment', generalCopyDetail: 'còpia general', roleAdds: ({ name }: Name) => `Afegeix «${name}» als teus rols`, roleSaved: ({ name }: Name) => `«${name}» i el seu preajust ja estan desats; Crea els torna a fer servir`, skillCount: ({ count }: Count) => `${count} ${count === 1 ? 'habilitat' : 'habilitats'}` },
    ja: { startsAs: '開始時の設定', startsAsDescription: '実行時のロール、エージェントとモデル、ツールです。プリセットと同じ項目で、設定時に変更できます。', role: 'ロール', roleGeneralCopy: ({ name }: Name) => `${name} · 指示の一般用コピー`, agentAndModel: 'エージェントとモデル', aSuggestion: '提案', generalCopyDetail: '一般用コピー', roleAdds: ({ name }: Name) => `「${name}」をロールに追加します`, roleSaved: ({ name }: Name) => `「${name}」とそのプリセットは保存済みです。作成すると再利用されます`, skillCount: ({ count }: Count) => `スキル ${count}件` },
    ru: { startsAs: 'Запускается как', startsAsDescription: 'Роль, в которой он работает, его агент и модель, а также инструменты. Те же поля, что и в пресете; их можно изменить при настройке.', role: 'Роль', roleGeneralCopy: ({ name }: Name) => `${name} · общая копия его инструкций`, agentAndModel: 'Агент и модель', aSuggestion: 'Предложение', generalCopyDetail: 'общая копия', roleAdds: ({ name }: Name) => `Добавляет «${name}» в ваши роли`, roleSaved: ({ name }: Name) => `«${name}» и его пресет уже сохранены; «Создать» использует их снова`, skillCount: ({ count }: Count) => `Навыков: ${count}` },
    pl: { startsAs: 'Startuje jako', startsAsDescription: 'Rola, w której działa, jego agent i model oraz narzędzia. Te same pola co w ustawieniu wstępnym; można je zmienić podczas konfiguracji.', role: 'Rola', roleGeneralCopy: ({ name }: Name) => `${name} · ogólna kopia jego instrukcji`, agentAndModel: 'Agent i model', aSuggestion: 'Sugestia', generalCopyDetail: 'kopia ogólna', roleAdds: ({ name }: Name) => `Dodaje „${name}” do Twoich ról`, roleSaved: ({ name }: Name) => `„${name}” i jego ustawienie wstępne są już zapisane; Utwórz użyje ich ponownie`, skillCount: ({ count }: Count) => `Umiejętności: ${count}` },
    'zh-Hans': { startsAs: '启动方式', startsAsDescription: '它运行时使用的角色、代理和模型，以及它的工具。与预设相同的字段；设置时可以更改。', role: '角色', roleGeneralCopy: ({ name }: Name) => `${name} · 其说明的通用副本`, agentAndModel: '代理和模型', aSuggestion: '建议', generalCopyDetail: '通用副本', roleAdds: ({ name }: Name) => `将“${name}”添加到你的角色`, roleSaved: ({ name }: Name) => `“${name}”及其预设已保存；创建时会再次使用`, skillCount: ({ count }: Count) => `${count} 个技能` },
    'zh-Hant': { startsAs: '啟動方式', startsAsDescription: '它執行時使用的角色、代理和模型，以及它的工具。與預設相同的欄位；設定時可以變更。', role: '角色', roleGeneralCopy: ({ name }: Name) => `${name} · 其說明的通用副本`, agentAndModel: '代理和模型', aSuggestion: '建議', generalCopyDetail: '通用副本', roleAdds: ({ name }: Name) => `將「${name}」新增到你的角色`, roleSaved: ({ name }: Name) => `「${name}」及其預設已儲存；建立時會再次使用`, skillCount: ({ count }: Count) => `${count} 個技能` },
} satisfies Record<SupportedLanguage, Record<string, string | ((params: never) => string)>>;

const sourceComparisons = {
    en: { instructionLinesDiffer: ({ count }: Count) => `${count} ${count === 1 ? 'line differs' : 'lines differ'} from yours`, skillWithdrawn: ({ name }: Name) => `${name} isn’t in the Store any more`, leaveOutSkill: 'Leave out' },
    fr: { instructionLinesDiffer: ({ count }: Count) => `${count} ${count === 1 ? 'ligne diffère' : 'lignes diffèrent'} de votre version`, skillWithdrawn: ({ name }: Name) => `${name} n’est plus dans la boutique`, leaveOutSkill: 'Laisser de côté' },
    de: { instructionLinesDiffer: ({ count }: Count) => `${count} ${count === 1 ? 'Zeile weicht' : 'Zeilen weichen'} von deiner Version ab`, skillWithdrawn: ({ name }: Name) => `${name} ist nicht mehr im Store`, leaveOutSkill: 'Weglassen' },
    es: { instructionLinesDiffer: ({ count }: Count) => `${count} ${count === 1 ? 'línea difiere' : 'líneas difieren'} de tu versión`, skillWithdrawn: ({ name }: Name) => `${name} ya no está en la tienda`, leaveOutSkill: 'Dejar fuera' },
    it: { instructionLinesDiffer: ({ count }: Count) => `${count} ${count === 1 ? 'riga differisce' : 'righe differiscono'} dalla tua versione`, skillWithdrawn: ({ name }: Name) => `${name} non è più nello Store`, leaveOutSkill: 'Lascia fuori' },
    pt: { instructionLinesDiffer: ({ count }: Count) => `${count} ${count === 1 ? 'linha difere' : 'linhas diferem'} da sua versão`, skillWithdrawn: ({ name }: Name) => `${name} já não está na loja`, leaveOutSkill: 'Deixar de fora' },
    ca: { instructionLinesDiffer: ({ count }: Count) => `${count} ${count === 1 ? 'línia difereix' : 'línies difereixen'} de la teva versió`, skillWithdrawn: ({ name }: Name) => `${name} ja no és a la botiga`, leaveOutSkill: 'Deixa fora' },
    ja: { instructionLinesDiffer: ({ count }: Count) => `元の指示と ${count} 行異なります`, skillWithdrawn: ({ name }: Name) => `${name} はストアにありません`, leaveOutSkill: '含めない' },
    ru: { instructionLinesDiffer: ({ count }: Count) => `Изменённых строк: ${count}`, skillWithdrawn: ({ name }: Name) => `${name} больше нет в магазине`, leaveOutSkill: 'Не включать' },
    pl: { instructionLinesDiffer: ({ count }: Count) => `Liczba wierszy różniących się od Twojej wersji: ${count}`, skillWithdrawn: ({ name }: Name) => `${name} nie jest już w sklepie`, leaveOutSkill: 'Pomiń' },
    'zh-Hans': { instructionLinesDiffer: ({ count }: Count) => `与原版有 ${count} 行不同`, skillWithdrawn: ({ name }: Name) => `商店已下架 ${name}`, leaveOutSkill: '不包含' },
    'zh-Hant': { instructionLinesDiffer: ({ count }: Count) => `與原版有 ${count} 行不同`, skillWithdrawn: ({ name }: Name) => `商店已下架 ${name}`, leaveOutSkill: '不包含' },
} satisfies Record<SupportedLanguage, Record<string, string | ((params: never) => string)>>;

const invalidSkillName = {
    en: ({ name }: Name) => `Add a valid name to SKILL.md for “${name}”.`,
    fr: ({ name }: Name) => `Ajoute un nom valide dans le fichier SKILL.md de « ${name} ».`,
    de: ({ name }: Name) => `Gib in der Datei SKILL.md für „${name}“ einen gültigen Namen an.`,
    es: ({ name }: Name) => `Añade un nombre válido en el archivo SKILL.md de «${name}».`,
    it: ({ name }: Name) => `Aggiungi un nome valido nel file SKILL.md di «${name}».`,
    pt: ({ name }: Name) => `Adiciona um nome válido ao ficheiro SKILL.md de «${name}».`,
    ca: ({ name }: Name) => `Afegeix un nom vàlid al fitxer SKILL.md de «${name}».`,
    ja: ({ name }: Name) => `「${name}」の SKILL.md に有効な名前を追加してください。`,
    ru: ({ name }: Name) => `Добавьте допустимое имя в файл SKILL.md для «${name}».`,
    pl: ({ name }: Name) => `Dodaj prawidłową nazwę w pliku SKILL.md dla „${name}”.`,
    'zh-Hans': ({ name }: Name) => `请在“${name}”的 SKILL.md 中添加有效名称。`,
    'zh-Hant': ({ name }: Name) => `請在「${name}」的 SKILL.md 中新增有效名稱。`,
} satisfies Record<SupportedLanguage, (params: Name) => string>;

function copy(words: readonly string[], language: SupportedLanguage) {
    // One shape for every language. Spreading the tables' unions would make the compiler write out every
    // language pair, which exceeds what it can serialize (TS7056).
    const starts: typeof startsAs.en = startsAs[language];
    const comparisons: typeof sourceComparisons.en = sourceComparisons[language];
    const facts: typeof personalFacts.en = personalFacts[language];
    return { ...starts, ...comparisons, releaseVersionRequired: releaseVersionRequired[language],
        invalidSkillName: invalidSkillName[language], personalFacts: facts,
        needsCatalogUnavailable: catalogs[language][0], needsCatalogEmpty: catalogs[language][1],
        fromMemory: words[0]!, memoryDescription: words[1]!, personalFact: words[2]!,
        skillsDescription: words[3]!, keepPrivate: words[4]!, asIs: words[5]!, generalCopy: words[6]!, reviewFiles: words[7]!,
        binaryKept: words[8]!, noMemory: words[9]!, noSkills: words[10]!, needsDescription: words[11]!, noNeeds: words[12]!,
        requirement: words[13]!, purpose: words[14]!, skipConsequence: words[15]!, software: words[16]!, accounts: words[17]!,
        mcp: words[18]!, addNeed: words[19]!, transport: words[20]!, command: words[21]!, url: words[22]!, arguments: words[23]!,
        headerNames: words[24]!, envNames: words[25]!, mcpReview: words[26]!, invalidNeed: words[27]! };
}

export const botTemplateEditorTranslations = {
    en: copy(['From memory', 'Choose reusable rules. Personal facts start off; review each item before including it.', 'Personal fact', 'Choose what travels. General copies change only this template.', 'Keep private', 'As is', 'General copy', 'Review files', 'Binary companion kept unchanged', 'No memory rules proposed', 'No skills proposed', 'Describe what a copy needs. Recipients use their own software, accounts and connections.', 'No needs added', 'Requirement', 'What it is for', 'If skipped', 'Software', 'Accounts', 'MCP servers', 'Add a need', 'Transport', 'Command', 'URL', 'Arguments · one per line', 'Header names · one per line', 'Environment names · one per line', 'Review command arguments and URL literals. Environment, header and URL query values become recipient inputs without defaults.', 'Check the name and definition before adding this need.'], 'en'),
    fr: copy(['Depuis la mémoire', 'Choisissez les règles réutilisables. Les faits personnels sont désactivés au départ.', 'Fait personnel', 'Choisissez ce qui est copié. Les copies générales ne modifient que ce modèle.', 'Garder privé', 'Tel quel', 'Copie générale', 'Vérifier les fichiers', 'Fichier binaire conservé', 'Aucune règle proposée', 'Aucune compétence proposée', 'Indiquez les besoins. Les destinataires utilisent leurs logiciels, comptes et connexions.', 'Aucun besoin ajouté', 'Nécessité', 'Utilité', 'Si ignoré', 'Logiciels', 'Comptes', 'Serveurs MCP', 'Ajouter un besoin', 'Transport', 'Commande', 'URL', 'Arguments · un par ligne', 'Noms des en-têtes · un par ligne', 'Variables d’environnement · une par ligne', 'Vérifiez les arguments et URL. Les valeurs d’environnement, d’en-têtes et de requête deviennent des entrées sans valeur par défaut.', 'Vérifiez le nom et la définition.'], 'fr'),
    de: copy(['Aus Erinnerungen', 'Wähle wiederverwendbare Regeln. Persönliche Fakten sind zunächst ausgeschaltet.', 'Persönlicher Fakt', 'Wähle die Inhalte. Allgemeine Kopien ändern nur diese Vorlage.', 'Privat halten', 'Unverändert', 'Allgemeine Kopie', 'Dateien prüfen', 'Binärdatei unverändert', 'Keine Regeln vorgeschlagen', 'Keine Fähigkeiten vorgeschlagen', 'Beschreibe die Voraussetzungen. Empfänger nutzen eigene Software, Konten und Verbindungen.', 'Keine Voraussetzungen', 'Anforderung', 'Zweck', 'Wenn übersprungen', 'Software', 'Konten', 'MCP-Server', 'Voraussetzung hinzufügen', 'Transport', 'Befehl', 'URL', 'Argumente · eines pro Zeile', 'Headernamen · einer pro Zeile', 'Umgebungsvariablen · eine pro Zeile', 'Prüfe Argumente und URLs. Umgebungs-, Header- und Abfragewerte werden Eingaben ohne Vorgaben.', 'Prüfe Name und Definition.'], 'de'),
    es: copy(['De la memoria', 'Elige reglas reutilizables. Los datos personales empiezan desactivados.', 'Dato personal', 'Elige qué se copia. Las copias generales solo cambian esta plantilla.', 'Mantener privado', 'Tal cual', 'Copia general', 'Revisar archivos', 'Archivo binario sin cambios', 'Sin reglas propuestas', 'Sin habilidades propuestas', 'Describe los requisitos. Los destinatarios usan sus propios programas, cuentas y conexiones.', 'Sin requisitos añadidos', 'Requisito', 'Para qué sirve', 'Si se omite', 'Programas', 'Cuentas', 'Servidores MCP', 'Añadir requisito', 'Transporte', 'Comando', 'URL', 'Argumentos · uno por línea', 'Cabeceras · una por línea', 'Variables de entorno · una por línea', 'Revisa argumentos y URL. Los valores de entorno, cabeceras y consultas serán entradas sin valores predeterminados.', 'Revisa el nombre y la definición.'], 'es'),
    it: copy(['Dalla memoria', 'Scegli regole riutilizzabili. I dati personali sono inizialmente disattivati.', 'Dato personale', 'Scegli cosa copiare. Le copie generali cambiano solo questo modello.', 'Mantieni privato', 'Invariato', 'Copia generale', 'Controlla file', 'File binario invariato', 'Nessuna regola proposta', 'Nessuna competenza proposta', 'Descrivi i requisiti. I destinatari usano software, account e connessioni propri.', 'Nessun requisito aggiunto', 'Requisito', 'A cosa serve', 'Se ignorato', 'Software', 'Account', 'Server MCP', 'Aggiungi requisito', 'Trasporto', 'Comando', 'URL', 'Argomenti · uno per riga', 'Intestazioni · una per riga', 'Variabili ambiente · una per riga', 'Controlla argomenti e URL. I valori di ambiente, intestazioni e query diventano input senza valori predefiniti.', 'Controlla nome e definizione.'], 'it'),
    pt: copy(['Da memória', 'Escolhe regras reutilizáveis. Os dados pessoais começam desativados.', 'Dado pessoal', 'Escolhe o que copiar. As cópias gerais alteram apenas este modelo.', 'Manter privado', 'Como está', 'Cópia geral', 'Rever ficheiros', 'Ficheiro binário inalterado', 'Sem regras propostas', 'Sem competências propostas', 'Descreve os requisitos. Os destinatários usam software, contas e ligações próprios.', 'Sem requisitos adicionados', 'Requisito', 'Para que serve', 'Se ignorado', 'Software', 'Contas', 'Servidores MCP', 'Adicionar requisito', 'Transporte', 'Comando', 'URL', 'Argumentos · um por linha', 'Cabeçalhos · um por linha', 'Variáveis de ambiente · uma por linha', 'Revê argumentos e URLs. Os valores de ambiente, cabeçalhos e consulta tornam-se entradas sem valores predefinidos.', 'Revê o nome e a definição.'], 'pt'),
    ca: copy(['De la memòria', 'Tria regles reutilitzables. Les dades personals comencen desactivades.', 'Dada personal', 'Tria què es copia. Les còpies generals només canvien aquesta plantilla.', 'Mantén privat', 'Tal qual', 'Còpia general', 'Revisa fitxers', 'Fitxer binari sense canvis', 'Cap regla proposada', 'Cap habilitat proposada', 'Descriu els requisits. Els destinataris fan servir programari, comptes i connexions propis.', 'Cap requisit afegit', 'Requisit', 'Per a què serveix', 'Si s’omet', 'Programari', 'Comptes', 'Servidors MCP', 'Afegeix requisit', 'Transport', 'Ordre', 'URL', 'Arguments · un per línia', 'Capçaleres · una per línia', 'Variables d’entorn · una per línia', 'Revisa arguments i URL. Els valors d’entorn, capçaleres i consulta esdevenen entrades sense valors per defecte.', 'Revisa el nom i la definició.'], 'ca'),
    ja: copy(['記憶から', '再利用するルールを選択します。個人的な事実は最初はオフです。', '個人的な事実', 'コピーする内容を選択します。一般用コピーはこのテンプレートだけを変更します。', '非公開のまま', 'そのまま', '一般用コピー', 'ファイルを確認', 'バイナリファイルは変更せず保持', 'ルールの提案はありません', 'スキルの提案はありません', '必要なものを指定します。受信者は自分のソフトウェア、アカウント、接続を使います。', '必要なものは未追加', '必要性', '用途', '省略した場合', 'ソフトウェア', 'アカウント', 'MCPサーバー', '必要なものを追加', 'トランスポート', 'コマンド', 'URL', '引数 · 1行に1つ', 'ヘッダー名 · 1行に1つ', '環境変数名 · 1行に1つ', '引数とURLを確認してください。環境変数、ヘッダー、クエリ値は既定値のない受信者入力になります。', '名前と定義を確認してください。'], 'ja'),
    ru: copy(['Из памяти', 'Выберите общие правила. Личные факты изначально выключены.', 'Личный факт', 'Выберите содержимое. Общие копии изменяют только этот шаблон.', 'Оставить личным', 'Как есть', 'Общая копия', 'Проверить файлы', 'Двоичный файл без изменений', 'Нет предложенных правил', 'Нет предложенных навыков', 'Укажите требования. Получатели используют свои программы, аккаунты и подключения.', 'Требования не добавлены', 'Обязательность', 'Назначение', 'Если пропустить', 'Программы', 'Аккаунты', 'MCP-серверы', 'Добавить требование', 'Транспорт', 'Команда', 'URL', 'Аргументы · по одному в строке', 'Заголовки · по одному в строке', 'Переменные среды · по одной в строке', 'Проверьте аргументы и URL. Значения среды, заголовков и запроса станут полями без значений по умолчанию.', 'Проверьте имя и определение.'], 'ru'),
    pl: copy(['Z pamięci', 'Wybierz wspólne reguły. Dane osobiste są początkowo wyłączone.', 'Dane osobiste', 'Wybierz zawartość. Kopie ogólne zmieniają tylko ten szablon.', 'Zachowaj prywatne', 'Bez zmian', 'Kopia ogólna', 'Sprawdź pliki', 'Plik binarny bez zmian', 'Brak proponowanych reguł', 'Brak proponowanych umiejętności', 'Opisz wymagania. Odbiorcy używają własnych programów, kont i połączeń.', 'Nie dodano wymagań', 'Wymaganie', 'Przeznaczenie', 'Po pominięciu', 'Programy', 'Konta', 'Serwery MCP', 'Dodaj wymaganie', 'Transport', 'Polecenie', 'URL', 'Argumenty · po jednym w wierszu', 'Nagłówki · po jednym w wierszu', 'Zmienne środowiska · po jednej w wierszu', 'Sprawdź argumenty i URL. Wartości środowiska, nagłówków i zapytania staną się polami bez wartości domyślnych.', 'Sprawdź nazwę i definicję.'], 'pl'),
    'zh-Hans': copy(['来自记忆', '选择可复用的规则。个人信息默认关闭。', '个人信息', '选择要复制的内容。通用副本只修改此模板。', '保持私有', '原样', '通用副本', '审核文件', '二进制文件保持不变', '没有建议的规则', '没有建议的技能', '描述所需内容。接收者使用自己的软件、账户和连接。', '尚未添加需求', '必要性', '用途', '跳过后的影响', '软件', '账户', 'MCP服务器', '添加需求', '传输方式', '命令', 'URL', '参数 · 每行一个', '请求头名称 · 每行一个', '环境变量名称 · 每行一个', '请审核参数和URL。环境变量、请求头和查询值会变为无默认值的接收者输入。', '请检查名称和定义。'], 'zh-Hans'),
    'zh-Hant': copy(['來自記憶', '選擇可重用的規則。個人資訊預設關閉。', '個人資訊', '選擇要複製的內容。通用副本只修改此範本。', '保持私人', '原樣', '通用副本', '審核檔案', '二進位檔案保持不變', '沒有建議的規則', '沒有建議的技能', '描述所需內容。接收者使用自己的軟體、帳戶及連線。', '尚未新增需求', '必要性', '用途', '略過後的影響', '軟體', '帳戶', 'MCP伺服器', '新增需求', '傳輸方式', '命令', 'URL', '參數 · 每行一個', '標頭名稱 · 每行一個', '環境變數名稱 · 每行一個', '請審核參數與URL。環境變數、標頭與查詢值會成為沒有預設值的接收者輸入。', '請檢查名稱與定義。'], 'zh-Hant'),
} satisfies Record<SupportedLanguage, ReturnType<typeof copy>>;
