import type { FormatNumber } from '@/utils/datetime/cachedIntlFormatters';

type ApplyParams = Readonly<{ item: string; machine: string }>;
type ApplyWords = readonly [string, string, string, string, string, string, string, string, string, string, string, string];
function copy(words: ApplyWords, appliedNow: string, always: string, alwaysFor: string, wants: string, sheet: readonly [string, string, string, string, string, string, string]) {
    const format = (text: string) => ({ item, machine }: ApplyParams) => text.replace('{item}', () => item).replace('{machine}', () => machine);
    return {
        thisSession: sheet[0], loadedWhenUsed: sheet[1], mcpServers: sheet[2], toolsEveryTurn: sheet[3], costUnknown: sheet[4],
        counts: ({ skills, mcp }: Readonly<{ skills: number; mcp: number }>) =>
            [skills || !mcp ? `${skills} ${skills === 1 ? sheet[6] : sheet[5]}` : '', mcp ? `${mcp} MCP` : ''].filter(Boolean).join(' · '),
        apply: { addedNow: format(words[0]), removedNow: format(words[1]), appliedNow: format(appliedNow), joinsNextTurn: format(words[2]), leavesNextTurn: format(words[3]),
            pendingNextTurn: format(words[4]), newSessionsOnly: format(words[5]), offline: format(words[6]), restart: format(words[7]),
            restartTerminal: format(words[8]), cannotResume: format(words[9]), nextStart: format(words[10]), saved: format(words[11]) },
        always: ({ place }: Readonly<{ place: string }>) => always.replace('{place}', () => place),
        alwaysFor: ({ agent, place }: Readonly<{ agent: string; place: string }>) => alwaysFor.replace('{agent}', () => agent).replace('{place}', () => place),
        wants: ({ agent, item }: Readonly<{ agent: string; item: string }>) => wants.replace('{agent}', () => agent).replace('{item}', () => item),
    };
}
const base = {
    en: copy(['{item} added · applied now', '{item} turned off · applied now', '{item} joins at the next turn', '{item} leaves at the next turn',
        'Changes apply at the next turn', 'Applies to new sessions', 'Applies when {machine} is back', 'Restart to apply',
        'Restart to apply · restart it from its terminal', "Couldn't apply · this session can't resume", 'Applies on the next start', 'Change saved'],
        'Changes applied now', 'Always in {place}', 'Always for {agent} in {place}', '{agent} wants {item} for this session',
        ['This session', 'Loaded when used', 'MCP servers', 'Tools · tokens every turn', 'Cost unknown', 'skills', 'skill']),
    ca: copy(['{item} afegit · aplicat ara', '{item} desactivat · aplicat ara', '{item} s’afegeix al torn següent', '{item} es treu al torn següent',
        'Els canvis s’apliquen al torn següent', 'S’aplica a sessions noves', 'S’aplica quan {machine} torni', 'Reinicia per aplicar',
        'Reinicia per aplicar · reinicia des del terminal', 'No s’ha pogut aplicar · la sessió no es pot reprendre', 'S’aplica al pròxim inici', 'Canvi desat'],
        'Canvis aplicats ara', 'Sempre a {place}', 'Sempre per a {agent} a {place}', '{agent} vol {item} per a aquesta sessió',
        ['Aquesta sessió', 'Es carreguen quan s’utilitzen', 'Servidors MCP', 'Eines · tokens cada torn', 'Cost desconegut', 'habilitats', 'habilitat']),
    de: copy(['{item} hinzugefügt · jetzt angewendet', '{item} ausgeschaltet · jetzt angewendet', '{item} kommt im nächsten Zug hinzu', '{item} entfällt im nächsten Zug',
        'Änderungen gelten ab dem nächsten Zug', 'Gilt für neue Sessions', 'Gilt, sobald {machine} wieder da ist', 'Zum Anwenden neu starten',
        'Zum Anwenden neu starten · im Terminal neu starten', 'Anwenden fehlgeschlagen · diese Session kann nicht fortgesetzt werden', 'Gilt beim nächsten Start', 'Änderung gespeichert'],
        'Änderungen jetzt angewendet', 'Immer in {place}', 'Immer für {agent} in {place}', '{agent} möchte {item} für diese Session',
        ['Diese Session', 'Bei Bedarf geladen', 'MCP-Server', 'Tools · Tokens pro Zug', 'Kosten unbekannt', 'Skills', 'Skill']),
    es: copy(['{item} añadido · aplicado ahora', '{item} desactivado · aplicado ahora', '{item} se añade en el siguiente turno', '{item} se quita en el siguiente turno',
        'Los cambios se aplican en el siguiente turno', 'Se aplica a sesiones nuevas', 'Se aplica cuando {machine} vuelva', 'Reinicia para aplicar',
        'Reinicia para aplicar · reinicia desde su terminal', 'No se pudo aplicar · esta sesión no puede reanudarse', 'Se aplica en el siguiente inicio', 'Cambio guardado'],
        'Cambios aplicados ahora', 'Siempre en {place}', 'Siempre para {agent} en {place}', '{agent} quiere {item} para esta sesión',
        ['Esta sesión', 'Se cargan al usarse', 'Servidores MCP', 'Herramientas · tokens cada turno', 'Coste desconocido', 'habilidades', 'habilidad']),
    fr: copy(['{item} ajouté · appliqué maintenant', '{item} désactivé · appliqué maintenant', '{item} rejoint au prochain tour', '{item} est retiré au prochain tour',
        'Les modifications s’appliquent au prochain tour', 'S’applique aux nouvelles sessions', 'S’applique au retour de {machine}', 'Redémarrer pour appliquer',
        'Redémarrer pour appliquer · depuis son terminal', 'Application impossible · cette session ne peut pas reprendre', 'S’applique au prochain démarrage', 'Modification enregistrée'],
        'Modifications appliquées maintenant', 'Toujours dans {place}', 'Toujours pour {agent} dans {place}', '{agent} souhaite {item} pour cette session',
        ['Cette session', 'Chargées à l’utilisation', 'Serveurs MCP', 'Outils · tokens à chaque tour', 'Coût inconnu', 'compétences', 'compétence']),
    it: copy(['{item} aggiunto · applicato ora', '{item} disattivato · applicato ora', '{item} si aggiunge al prossimo turno', '{item} viene rimosso al prossimo turno',
        'Le modifiche si applicano al prossimo turno', 'Si applica alle nuove sessioni', 'Si applica quando {machine} torna', 'Riavvia per applicare',
        'Riavvia per applicare · dal suo terminale', 'Impossibile applicare · questa sessione non può riprendere', 'Si applica al prossimo avvio', 'Modifica salvata'],
        'Modifiche applicate ora', 'Sempre in {place}', 'Sempre per {agent} in {place}', '{agent} vuole {item} per questa sessione',
        ['Questa sessione', 'Caricate quando usate', 'Server MCP', 'Strumenti · token a ogni turno', 'Costo sconosciuto', 'abilità', 'abilità']),
    ja: copy(['{item} を追加 · 適用済み', '{item} をオフ · 適用済み', '{item} は次のターンで追加されます', '{item} は次のターンで外れます',
        '変更は次のターンで適用されます', '新しいセッションに適用', '{machine} が戻ると適用', '再起動して適用',
        '再起動して適用 · ターミナルから再起動してください', '適用できません · このセッションは再開できません', '次の起動時に適用', '変更を保存しました'],
        '変更を適用しました', '{place} で常に許可', '{place} で {agent} に常に許可', '{agent} がこのセッションで {item} を使いたいと要求しています',
        ['このセッション', '使用時に読み込み', 'MCP サーバー', 'ツール · 毎ターンのトークン', 'コスト不明', 'スキル', 'スキル']),
    pl: copy(['{item} dodano · zastosowano', '{item} wyłączono · zastosowano', '{item} zostanie dodane w następnej turze', '{item} zostanie usunięte w następnej turze',
        'Zmiany zostaną zastosowane w następnej turze', 'Dotyczy nowych sesji', 'Zostanie zastosowane, gdy {machine} wróci', 'Uruchom ponownie, aby zastosować',
        'Uruchom ponownie, aby zastosować · ze swojego terminala', 'Nie można zastosować · tej sesji nie można wznowić', 'Dotyczy następnego uruchomienia', 'Zmiana zapisana'],
        'Zmiany zastosowane', 'Zawsze w {place}', 'Zawsze dla {agent} w {place}', '{agent} chce {item} w tej sesji',
        ['Ta sesja', 'Ładowane przy użyciu', 'Serwery MCP', 'Narzędzia · tokeny w każdej turze', 'Koszt nieznany', 'umiejętności', 'umiejętność']),
    pt: copy(['{item} adicionado · aplicado agora', '{item} desativado · aplicado agora', '{item} entra no próximo turno', '{item} sai no próximo turno',
        'As alterações aplicam-se no próximo turno', 'Aplica-se a novas sessões', 'Aplica-se quando {machine} voltar', 'Reinicie para aplicar',
        'Reinicie para aplicar · a partir do terminal', 'Não foi possível aplicar · esta sessão não pode ser retomada', 'Aplica-se na próxima inicialização', 'Alteração salva'],
        'Alterações aplicadas agora', 'Sempre em {place}', 'Sempre para {agent} em {place}', '{agent} quer {item} para esta sessão',
        ['Esta sessão', 'Carregadas quando usadas', 'Servidores MCP', 'Ferramentas · tokens a cada turno', 'Custo desconhecido', 'habilidades', 'habilidade']),
    ru: copy(['{item} добавлено · применено', '{item} отключено · применено', '{item} добавится на следующем ходе', '{item} отключится на следующем ходе',
        'Изменения применятся на следующем ходе', 'Применяется к новым сессиям', 'Применится, когда {machine} вернётся', 'Перезапустите для применения',
        'Перезапустите для применения · из терминала сессии', 'Не удалось применить · эту сессию нельзя возобновить', 'Применится при следующем запуске', 'Изменение сохранено'],
        'Изменения применены', 'Всегда в {place}', 'Всегда для {agent} в {place}', '{agent} хочет использовать {item} в этой сессии',
        ['Эта сессия', 'Загружаются при использовании', 'Серверы MCP', 'Инструменты · токены на каждом ходе', 'Стоимость неизвестна', 'навыков', 'навык']),
    zhHans: copy(['已添加 {item} · 已立即应用', '已关闭 {item} · 已立即应用', '{item} 将在下一轮加入', '{item} 将在下一轮移除',
        '更改将在下一轮应用', '应用于新会话', '{machine} 恢复后应用', '重启以应用', '重启以应用 · 请从会话终端重启', '无法应用 · 此会话无法恢复', '下次启动时应用', '更改已保存'],
        '更改已立即应用', '在 {place} 中始终允许', '在 {place} 中始终允许 {agent}', '{agent} 希望在此会话中使用 {item}',
        ['此会话', '使用时加载', 'MCP 服务器', '工具 · 每轮 token', '费用未知', '技能', '技能']),
    zhHant: copy(['已新增 {item} · 已立即套用', '已關閉 {item} · 已立即套用', '{item} 將在下一輪加入', '{item} 將在下一輪移除',
        '變更將在下一輪套用', '套用於新工作階段', '{machine} 恢復後套用', '重新啟動以套用', '重新啟動以套用 · 請從工作階段終端重新啟動', '無法套用 · 此工作階段無法繼續', '下次啟動時套用', '變更已儲存'],
        '變更已立即套用', '在 {place} 中永遠允許', '在 {place} 中永遠允許 {agent}', '{agent} 希望在此工作階段中使用 {item}',
        ['此工作階段', '使用時載入', 'MCP 伺服器', '工具 · 每輪 token', '費用未知', '技能', '技能']),
} as const;

type SheetWords = readonly [string, string, string, string, string, string, string, string, string, string, string, string, string, string, string, string, string, string, string];
function sheet(w: SheetWords) {
    const fill = (text: string, params: Readonly<Record<string, string | number>>) => text.replace(/\{(\w+)\}/g, (_, key: string) => String(params[key] ?? ''));
    return { title: w[0], added: w[1], turnedOff: w[2], add: w[3], search: w[4], noMatch: ({ query }: Readonly<{ query: string }>) => fill(w[5], { query }),
        nothingToAdd: w[6], noSkills: w[7], noServers: w[8], browse: w[9], checking: w[10], checkFailed: w[11],
        offline: ({ machine }: Readonly<{ machine: string }>) => fill(w[12], { machine }),
        nativeFound: ({ count, machine }: Readonly<{ count: number; machine: string }>) => fill(w[13], { count, machine }),
        nativeCantTurnOff: ({ agent }: Readonly<{ agent: string }>) => fill(w[14], { agent }),
        removeLabel: ({ item }: Readonly<{ item: string }>) => fill(w[15], { item }),
        turnOnLabel: ({ item }: Readonly<{ item: string }>) => fill(w[16], { item }),
        itemAdded: ({ item }: Readonly<{ item: string }>) => fill(w[17], { item }),
        itemRemoved: ({ item }: Readonly<{ item: string }>) => fill(w[18], { item }) };
}
/** The D34 Restart line's own states (the idle words are `apply.restart`). */
function restart(restarting: string, failed: string) {
    return { restarting, failed };
}
/** The Agent's enable request (P8 U8.5, lab xi Q): its decisions, consequence, facts and settled lines. */
type AskWords = readonly [string, string, string, string, string, string, string, string, string, string, string,
    string, string, string, string, string, string, string, string, string, string];
function ask(w: AskWords) {
    const fill = (text: string, params: Readonly<Record<string, string>>) => text.replace(/\{(\w+)\}/g, (_, key: string) => params[key] ?? '');
    type P = Readonly<Record<string, string>>;
    return { notNow: w[0], allowSession: w[1], offIn: (p: P) => fill(w[2], p), offHere: (p: P) => fill(w[3], p),
        alwaysTurnsOn: (p: P) => fill(w[4], p), alwaysTurnsOnAgent: (p: P) => fill(w[5], p),
        joinsAfterTurn: w[6], readyNow: w[7], nextStart: w[8], allowedSession: (p: P) => fill(w[9], p), alwaysOn: (p: P) => fill(w[10], p),
        alwaysOnMeta: w[11], saving: w[12], alwaysFailed: w[13], declinedMeta: (p: P) => fill(w[14], p),
        decisionFailed: (p: P) => fill(w[15], p), signIn: (p: P) => fill(w[16], p), tryAgain: w[17], undo: w[18], connected: w[19],
        alwaysTurnsOnMachine: (p: P) => fill(w[20], p) };
}
const askWords = {
    en: ask(["Not now", "Allow for this session", "{item} is off in {place}.", "{item} is off for this session.", "{always} turns it on for every session in {place}, on every machine.", "{always} turns it on for {agent} in every session in {place}.", "Joins after this turn", "Ready now", "Applies on the next start", "{item} allowed for this session", "{item} is on in {place}", "for every session there", "Saving…", "Couldn’t save Always", "{agent} continues without {item}", "Couldn’t turn on {item}", "Sign in to {item}", "Try again", "Undo", "Connected", "{always} turns it on for every session on {place}."]),
    ca: ask(["Ara no", "Permet per a aquesta sessió", "{item} està desactivat a {place}.", "{item} està desactivat per a aquesta sessió.", "{always} l’activa per a totes les sessions a {place}, a totes les màquines.", "{always} l’activa per a {agent} a totes les sessions a {place}.", "S’afegeix després d’aquest torn", "Llest ara", "S’aplica al pròxim inici", "{item} permès per a aquesta sessió", "{item} està activat a {place}", "per a totes les sessions d’allà", "Desant…", "No s’ha pogut desar «Sempre»", "{agent} continua sense {item}", "No s’ha pogut activar {item}", "Inicia la sessió a {item}", "Torna-ho a provar", "Desfés", "Connectat", "{always} l’activa per a totes les sessions a {place}."]),
    de: ask(["Nicht jetzt", "Für diese Session erlauben", "{item} ist in {place} aus.", "{item} ist für diese Session aus.", "{always} schaltet es für jede Session in {place} ein, auf jedem Rechner.", "{always} schaltet es für {agent} in jeder Session in {place} ein.", "Kommt nach diesem Zug hinzu", "Jetzt bereit", "Gilt beim nächsten Start", "{item} für diese Session erlaubt", "{item} ist in {place} an", "für jede Session dort", "Wird gespeichert…", "„Immer“ konnte nicht gespeichert werden", "{agent} macht ohne {item} weiter", "{item} konnte nicht eingeschaltet werden", "Bei {item} anmelden", "Erneut versuchen", "Rückgängig", "Verbunden", "{always} schaltet es für jede Session auf {place} ein."]),
    es: ask(["Ahora no", "Permitir en esta sesión", "{item} está desactivado en {place}.", "{item} está desactivado en esta sesión.", "{always} lo activa en todas las sesiones de {place}, en todas las máquinas.", "{always} lo activa para {agent} en todas las sesiones de {place}.", "Se añade después de este turno", "Listo ahora", "Se aplica en el siguiente inicio", "{item} permitido en esta sesión", "{item} está activado en {place}", "en todas las sesiones de allí", "Guardando…", "No se pudo guardar «Siempre»", "{agent} sigue sin {item}", "No se pudo activar {item}", "Iniciar sesión en {item}", "Reintentar", "Deshacer", "Conectado", "{always} lo activa en todas las sesiones de {place}."]),
    fr: ask(["Pas maintenant", "Autoriser pour cette session", "{item} est désactivé dans {place}.", "{item} est désactivé pour cette session.", "{always} l’active pour chaque session dans {place}, sur chaque machine.", "{always} l’active pour {agent} dans chaque session de {place}.", "Rejoint après ce tour", "Prêt maintenant", "S’applique au prochain démarrage", "{item} autorisé pour cette session", "{item} est activé dans {place}", "pour chaque session là-bas", "Enregistrement…", "Impossible d’enregistrer « Toujours »", "{agent} continue sans {item}", "Impossible d’activer {item}", "Se connecter à {item}", "Réessayer", "Annuler", "Connecté", "{always} l’active pour chaque session sur {place}."]),
    it: ask(["Non ora", "Consenti per questa sessione", "{item} è disattivato in {place}.", "{item} è disattivato per questa sessione.", "{always} lo attiva per ogni sessione in {place}, su ogni macchina.", "{always} lo attiva per {agent} in ogni sessione in {place}.", "Si aggiunge dopo questo turno", "Pronto ora", "Si applica al prossimo avvio", "{item} consentito per questa sessione", "{item} è attivo in {place}", "per ogni sessione lì", "Salvataggio…", "Impossibile salvare «Sempre»", "{agent} continua senza {item}", "Impossibile attivare {item}", "Accedi a {item}", "Riprova", "Annulla", "Connesso", "{always} lo attiva per ogni sessione su {place}."]),
    ja: ask(["今はしない", "このセッションで許可", "{item} は {place} でオフです。", "{item} はこのセッションでオフです。", "{always} を選ぶと、{place} のすべてのセッションで、すべてのマシンでオンになります。", "{always} を選ぶと、{place} のすべてのセッションで {agent} に対してオンになります。", "このターンの後に追加", "すぐに使えます", "次の起動時に適用", "このセッションで {item} を許可しました", "{item} は {place} でオンです", "そこでのすべてのセッション", "保存中…", "「常に」を保存できませんでした", "{agent} は {item} なしで続けます", "{item} をオンにできませんでした", "{item} にサインイン", "再試行", "元に戻す", "接続済み", "{always} を選ぶと、{place} のすべてのセッションでオンになります。"]),
    pl: ask(["Nie teraz", "Zezwól w tej sesji", "{item} jest wyłączone w {place}.", "{item} jest wyłączone w tej sesji.", "{always} włącza je w każdej sesji w {place}, na każdej maszynie.", "{always} włącza je dla {agent} w każdej sesji w {place}.", "Dołączy po tej turze", "Gotowe teraz", "Dotyczy następnego uruchomienia", "{item} dozwolone w tej sesji", "{item} jest włączone w {place}", "w każdej sesji tam", "Zapisywanie…", "Nie udało się zapisać „Zawsze”", "{agent} kontynuuje bez {item}", "Nie udało się włączyć {item}", "Zaloguj się do {item}", "Spróbuj ponownie", "Cofnij", "Połączono", "{always} włącza je w każdej sesji na {place}."]),
    pt: ask(["Agora não", "Permitir nesta sessão", "{item} está desativado em {place}.", "{item} está desativado nesta sessão.", "{always} ativa-o em todas as sessões de {place}, em todas as máquinas.", "{always} ativa-o para {agent} em todas as sessões de {place}.", "Entra após este turno", "Pronto agora", "Aplica-se na próxima inicialização", "{item} permitido nesta sessão", "{item} está ativado em {place}", "em todas as sessões lá", "A guardar…", "Não foi possível guardar «Sempre»", "{agent} continua sem {item}", "Não foi possível ativar {item}", "Iniciar sessão em {item}", "Tentar novamente", "Desfazer", "Ligado", "{always} ativa-o em todas as sessões em {place}."]),
    ru: ask(["Не сейчас", "Разрешить в этой сессии", "{item} отключено в {place}.", "{item} отключено в этой сессии.", "{always} включает его в каждой сессии в {place}, на каждой машине.", "{always} включает его для {agent} в каждой сессии в {place}.", "Подключится после этого хода", "Готово", "Применится при следующем запуске", "{item} разрешено в этой сессии", "{item} включено в {place}", "для каждой сессии там", "Сохранение…", "Не удалось сохранить «Всегда»", "{agent} продолжит без {item}", "Не удалось включить {item}", "Войти в {item}", "Повторить", "Отменить", "Подключено", "{always} включает его в каждой сессии на {place}."]),
    zhHans: ask(["暂不", "在此会话中允许", "{item} 在 {place} 中已关闭。", "{item} 在此会话中已关闭。", "{always} 会在 {place} 的每个会话、每台机器上开启它。", "{always} 会在 {place} 的每个会话中为 {agent} 开启它。", "本轮之后加入", "已就绪", "下次启动时生效", "已在此会话中允许 {item}", "{item} 已在 {place} 中开启", "适用于那里的每个会话", "正在保存…", "无法保存“始终”", "{agent} 将在没有 {item} 的情况下继续", "无法开启 {item}", "登录 {item}", "重试", "撤销", "已连接", "{always} 会在 {place} 上的每个会话中开启它。"]),
    zhHant: ask(["暫不", "在此工作階段中允許", "{item} 在 {place} 中已關閉。", "{item} 在此工作階段中已關閉。", "{always} 會在 {place} 的每個工作階段、每台機器上開啟它。", "{always} 會在 {place} 的每個工作階段中為 {agent} 開啟它。", "本輪之後加入", "已就緒", "下次啟動時生效", "已在此工作階段中允許 {item}", "{item} 已在 {place} 中開啟", "適用於那裡的每個工作階段", "正在儲存…", "無法儲存「一律」", "{agent} 將在沒有 {item} 的情況下繼續", "無法開啟 {item}", "登入 {item}", "重試", "復原", "已連線", "{always} 會在 {place} 上的每個工作階段中開啟它。"]),
} as const;
/** MCP tool approval's Always allow (P8 U8.5, lab xa A): the decision and its settled line. */
function toolAsk(w: readonly [string, string, string, string, string, string, string, string, string, string, string, string, string, string, string, string, string]) {
    const fill = (text: string, params: Readonly<Record<string, string>>) => text.replace(/\{(\w+)\}/g, (_, key: string) => params[key] ?? '');
    return { alwaysAllow: w[0], alwaysAllowed: (p: Readonly<{ tool: string }>) => fill(w[1], p),
        savedIn: (p: Readonly<{ server: string }>) => fill(w[2], p), couldntSave: w[3], toolSettings: w[4],
        // Offered native choices (lab mb B): what a scope means, a withheld lasting choice, a subagent's request.
        untilSessionEnds: w[5], savedForLater: w[6],
        ownerRequired: (p: Readonly<{ owner?: string }> = {}) => p.owner ? fill(w[9], { owner: p.owner }) : w[7],
        fromSubagent: (p: Readonly<{ subtitle: string; subagent?: string }>) => fill(p.subagent ? w[10] : w[8],
            { subtitle: p.subtitle, subagent: p.subagent ?? '' }),
        // The field an offered choice that accepts feedback opens before it is sent.
        feedbackPlaceholder: w[11],
        // The one trigger the lasting choices fold behind on the decision row.
        alwaysMenu: w[12],
        // The heading over the folded lasting choices, in their menu and on a phone's sheet.
        alwaysHeading: w[13],
        shortenedInput: (p: Readonly<{ size: number }>, formatNumber: FormatNumber) => fill(w[14], { size: formatNumber(p.size) }),
        omittedInput: (p: Readonly<{ size: number }>, formatNumber: FormatNumber) => fill(w[15], { size: formatNumber(p.size) }),
        openFullInput: w[16] };
}
const toolAskWords = {
    en: toolAsk(["Always allow", "Always allowed {tool}", "saved in {server}’s tool settings", "Couldn’t save", "Tool settings", "Until this session ends", "Saved for later sessions", "Only the session owner can save a lasting rule.", "From a subagent · {subtitle}", "Only {owner} can save a lasting rule.", "From {subagent} · {subtitle}", "Add a note for the agent (optional)", "Always…", "Allow now, and don’t ask again", "Shortened preview · {size} bytes", "… {size} bytes omitted …", "Open full input"]),
    ca: toolAsk(["Permet sempre", "{tool} sempre permès", "desat a la configuració d’eines de {server}", "No s’ha pogut desar", "Configuració d’eines", "Fins que acabi aquesta sessió", "Desat per a sessions futures", "Només el propietari de la sessió pot desar una regla permanent.", "D’un subagent · {subtitle}", "Només {owner} pot desar una regla permanent.", "De {subagent} · {subtitle}", "Afegeix una nota per a l’agent (opcional)", "Sempre…", "Permet ara i no ho tornis a preguntar", "Vista prèvia abreujada · {size} bytes", "… S’han omès {size} bytes …", "Obre l’entrada completa"]),
    de: toolAsk(["Immer erlauben", "{tool} immer erlaubt", "in den Tool-Einstellungen von {server} gespeichert", "Speichern fehlgeschlagen", "Tool-Einstellungen", "Bis diese Session endet", "Für spätere Sessions gespeichert", "Nur der Session-Inhaber kann eine dauerhafte Regel speichern.", "Von einem Subagenten · {subtitle}", "Nur {owner} kann eine dauerhafte Regel speichern.", "Von {subagent} · {subtitle}", "Notiz für den Agenten hinzufügen (optional)", "Immer…", "Jetzt erlauben und nicht mehr fragen", "Gekürzte Vorschau · {size} Byte", "… {size} Byte ausgelassen …", "Vollständige Eingabe öffnen"]),
    es: toolAsk(["Permitir siempre", "{tool} permitido siempre", "guardado en los ajustes de herramientas de {server}", "No se pudo guardar", "Ajustes de herramientas", "Hasta que termine esta sesión", "Guardado para próximas sesiones", "Solo el propietario de la sesión puede guardar una regla permanente.", "De un subagente · {subtitle}", "Solo {owner} puede guardar una regla permanente.", "De {subagent} · {subtitle}", "Añade una nota para el agente (opcional)", "Siempre…", "Permitir ahora y no volver a preguntar", "Vista previa abreviada · {size} bytes", "… Se omitieron {size} bytes …", "Abrir la entrada completa"]),
    fr: toolAsk(["Toujours autoriser", "{tool} toujours autorisé", "enregistré dans les réglages d’outils de {server}", "Enregistrement impossible", "Réglages des outils", "Jusqu’à la fin de cette session", "Enregistré pour les prochaines sessions", "Seul le propriétaire de la session peut enregistrer une règle durable.", "D’un sous-agent · {subtitle}", "Seul {owner} peut enregistrer une règle durable.", "De {subagent} · {subtitle}", "Ajouter une note pour l’agent (facultatif)", "Toujours…", "Autoriser maintenant et ne plus demander", "Aperçu abrégé · {size} octets", "… {size} octets omis …", "Ouvrir la saisie complète"]),
    it: toolAsk(["Consenti sempre", "{tool} consentito sempre", "salvato nelle impostazioni strumenti di {server}", "Impossibile salvare", "Impostazioni strumenti", "Fino alla fine di questa sessione", "Salvato per le prossime sessioni", "Solo il proprietario della sessione può salvare una regola permanente.", "Da un subagente · {subtitle}", "Solo {owner} può salvare una regola permanente.", "Da {subagent} · {subtitle}", "Aggiungi una nota per l’agente (facoltativo)", "Sempre…", "Consenti ora e non chiedere più", "Anteprima abbreviata · {size} byte", "… {size} byte omessi …", "Apri l’input completo"]),
    ja: toolAsk(["常に許可", "{tool} を常に許可しました", "{server} のツール設定に保存しました", "保存できませんでした", "ツール設定", "このセッションが終わるまで", "今後のセッション用に保存", "永続的なルールを保存できるのはセッションの所有者だけです。", "サブエージェントから · {subtitle}", "永続的なルールを保存できるのは {owner} だけです。", "{subagent} から · {subtitle}", "エージェントへのメモを追加（任意）", "常に…", "今回は許可し、今後は確認しない", "短縮プレビュー · {size} バイト", "… {size} バイトを省略 …", "入力全体を開く"]),
    pl: toolAsk(["Zawsze zezwalaj", "{tool} zawsze dozwolone", "zapisano w ustawieniach narzędzi {server}", "Nie udało się zapisać", "Ustawienia narzędzi", "Do końca tej sesji", "Zapisane na kolejne sesje", "Tylko właściciel sesji może zapisać trwałą regułę.", "Od podagenta · {subtitle}", "Tylko {owner} może zapisać trwałą regułę.", "Od {subagent} · {subtitle}", "Dodaj notatkę dla agenta (opcjonalnie)", "Zawsze…", "Zezwól teraz i nie pytaj ponownie", "Skrócony podgląd · {size} B", "… Pominięto {size} B …", "Otwórz pełne dane wejściowe"]),
    pt: toolAsk(["Permitir sempre", "{tool} permitido sempre", "guardado nas definições de ferramentas de {server}", "Não foi possível guardar", "Definições de ferramentas", "Até esta sessão terminar", "Guardado para sessões futuras", "Só o proprietário da sessão pode guardar uma regra permanente.", "De um subagente · {subtitle}", "Só {owner} pode guardar uma regra permanente.", "De {subagent} · {subtitle}", "Adicionar uma nota para o agente (opcional)", "Sempre…", "Permitir agora e não perguntar novamente", "Pré-visualização abreviada · {size} bytes", "… {size} bytes omitidos …", "Abrir a entrada completa"]),
    ru: toolAsk(["Всегда разрешать", "{tool} всегда разрешено", "сохранено в настройках инструментов {server}", "Не удалось сохранить", "Настройки инструментов", "До конца этой сессии", "Сохранено для следующих сессий", "Только владелец сессии может сохранить постоянное правило.", "От субагента · {subtitle}", "Только {owner} может сохранить постоянное правило.", "От {subagent} · {subtitle}", "Добавьте заметку для агента (необязательно)", "Всегда…", "Разрешить сейчас и больше не спрашивать", "Сокращённый просмотр · {size} байт", "… Пропущено {size} байт …", "Открыть полный ввод"]),
    zhHans: toolAsk(["始终允许", "已始终允许 {tool}", "已保存到 {server} 的工具设置", "无法保存", "工具设置", "直到此会话结束", "已为以后的会话保存", "只有会话所有者可以保存长期规则。", "来自子代理 · {subtitle}", "只有 {owner} 可以保存长期规则。", "来自 {subagent} · {subtitle}", "给代理添加备注（可选）", "始终…", "现在允许，且不再询问", "缩略预览 · {size} 字节", "… 已省略 {size} 字节 …", "打开完整输入"]),
    zhHant: toolAsk(["一律允許", "已一律允許 {tool}", "已儲存到 {server} 的工具設定", "無法儲存", "工具設定", "直到此工作階段結束", "已為之後的工作階段儲存", "只有工作階段擁有者可以儲存長期規則。", "來自子代理 · {subtitle}", "只有 {owner} 可以儲存長期規則。", "來自 {subagent} · {subtitle}", "給代理新增備註（選填）", "一律…", "現在允許，且不再詢問", "縮略預覽 · {size} 位元組", "… 已省略 {size} 位元組 …", "開啟完整輸入"]),
} as const;
/** The answers Happier's own Agent plugins offer, in the App's words (`presentNativePermissionChoiceLabel`). */
function offered(w: readonly [string, string, string, string, string, string, string]) {
    const fill = (text: string, params: Readonly<Record<string, string>>) => text.replace(/\{(\w+)\}/g, (_, key: string) => params[key] ?? '');
    return { commandRule: w[0], allEdits: w[1], namedForSession: (p: Readonly<{ name: string }>) => fill(w[2], p), forAccount: w[3],
        networkOnce: w[4], alwaysIn: (p: Readonly<{ agent: string }>) => fill(w[5], p),
        runStepOnce: (p: Readonly<{ command: string; step: string }>) => fill(w[6], p) };
}
const offeredWords = {
    en: offered(["Allow this command rule", "Allow all edits for this session", "Allow {name} for this session", "Always allow for this Account", "Allow network once", "Always allow in {agent}", "Run {command} once ({step})"]),
    ca: offered(["Permet aquesta regla d’ordres", "Permet totes les edicions en aquesta sessió", "Permet {name} en aquesta sessió", "Permet sempre per a aquest compte", "Permet la xarxa una vegada", "Permet sempre a {agent}", "Executa {command} una vegada ({step})"]),
    de: offered(["Diese Befehlsregel erlauben", "Alle Änderungen für diese Session erlauben", "{name} für diese Session erlauben", "Für diesen Account immer erlauben", "Netzwerk einmal erlauben", "In {agent} immer erlauben", "{command} einmal ausführen ({step})"]),
    es: offered(["Permitir esta regla de comandos", "Permitir todas las ediciones en esta sesión", "Permitir {name} en esta sesión", "Permitir siempre para esta cuenta", "Permitir la red una vez", "Permitir siempre en {agent}", "Ejecutar {command} una vez ({step})"]),
    fr: offered(["Autoriser cette règle de commande", "Autoriser toutes les modifications pour cette session", "Autoriser {name} pour cette session", "Toujours autoriser pour ce compte", "Autoriser le réseau une fois", "Toujours autoriser dans {agent}", "Exécuter {command} une fois ({step})"]),
    it: offered(["Consenti questa regola di comando", "Consenti tutte le modifiche per questa sessione", "Consenti {name} per questa sessione", "Consenti sempre per questo account", "Consenti la rete una volta", "Consenti sempre in {agent}", "Esegui {command} una volta ({step})"]),
    ja: offered(["このコマンドルールを許可", "このセッションのすべての編集を許可", "このセッションで {name} を許可", "このアカウントで常に許可", "ネットワークを1回だけ許可", "{agent} で常に許可", "{command} を1回だけ実行（{step}）"]),
    pl: offered(["Zezwól na tę regułę polecenia", "Zezwól na wszystkie edycje w tej sesji", "Zezwól na {name} w tej sesji", "Zawsze zezwalaj dla tego konta", "Zezwól na sieć jednorazowo", "Zawsze zezwalaj w {agent}", "Uruchom {command} jednorazowo ({step})"]),
    pt: offered(["Permitir esta regra de comando", "Permitir todas as edições nesta sessão", "Permitir {name} nesta sessão", "Permitir sempre para esta conta", "Permitir a rede uma vez", "Permitir sempre em {agent}", "Executar {command} uma vez ({step})"]),
    ru: offered(["Разрешить это правило команды", "Разрешить все правки в этой сессии", "Разрешить {name} в этой сессии", "Всегда разрешать для этого аккаунта", "Разрешить сеть один раз", "Всегда разрешать в {agent}", "Выполнить {command} один раз ({step})"]),
    zhHans: offered(["允许此命令规则", "在此会话中允许所有编辑", "在此会话中允许 {name}", "对此账户始终允许", "允许一次网络访问", "在 {agent} 中始终允许", "运行一次 {command}（{step}）"]),
    zhHant: offered(["允許此指令規則", "在此工作階段中允許所有編輯", "在此工作階段中允許 {name}", "對此帳戶一律允許", "允許一次網路存取", "在 {agent} 中一律允許", "執行一次 {command}（{step}）"]),
} as const;
/** The composer `$` picker's group titles (P6 U6.8): the Session's own skills, the library, a Machine's Found skills. */
function picker(w: readonly [string, string, string]) {
    return { inThisSession: w[0], yourLibrary: w[1], foundOn: ({ machine }: Readonly<{ machine: string }>) => w[2].replace('{machine}', () => machine) };
}
const pickerWords = {
    en: picker(["In this session", "Your library", "Found on {machine}"]),
    ca: picker(["En aquesta sessió", "La teva biblioteca", "Trobades a {machine}"]),
    de: picker(["In dieser Session", "Deine Bibliothek", "Gefunden auf {machine}"]),
    es: picker(["En esta sesión", "Tu biblioteca", "Encontradas en {machine}"]),
    fr: picker(["Dans cette session", "Votre bibliothèque", "Trouvées sur {machine}"]),
    it: picker(["In questa sessione", "La tua libreria", "Trovate su {machine}"]),
    ja: picker(["このセッション", "ライブラリ", "{machine} で見つかったもの"]),
    pl: picker(["W tej sesji", "Twoja biblioteka", "Znalezione na {machine}"]),
    pt: picker(["Nesta sessão", "A sua biblioteca", "Encontradas em {machine}"]),
    ru: picker(["В этой сессии", "Ваша библиотека", "Найдено на {machine}"]),
    zhHans: picker(["此会话中", "你的技能库", "在 {machine} 上找到"]),
    zhHant: picker(["此工作階段中", "你的技能庫", "在 {machine} 上找到"]),
} as const;
/** P8 owns the apply and sheet words; every surface consumes this same locale projection. */
export const sessionCapabilityTranslations = {
    en: { ...base.en, ask: askWords.en, toolAsk: toolAskWords.en, offered: offeredWords.en, picker: pickerWords.en, sheet: sheet(['This session gets', 'Added for this session', 'Off for this session', 'Add a skill or MCP server', 'Search skills and MCP servers', 'Nothing matches “{query}”', 'Everything available is already on', 'No skills for this session', 'No MCP servers yet', 'Browse', 'Checking what this session gets…', 'Couldn’t check what this session gets', '{machine} is offline', 'Also {count} skills found on {machine}', '{agent} can’t turn these off per session', 'Turn {item} off for this session', 'Turn {item} on for this session', '{item} added', '{item} removed']), restart: restart('Restarting…', "Couldn't restart · Try again") },
    ca: { ...base.ca, ask: askWords.ca, toolAsk: toolAskWords.ca, offered: offeredWords.ca, picker: pickerWords.ca, sheet: sheet(['Aquesta sessió té', 'Afegit per a aquesta sessió', 'Desactivat per a aquesta sessió', 'Afegeix una habilitat o un servidor MCP', 'Cerca habilitats i servidors MCP', 'Res no coincideix amb «{query}»', 'Tot el que hi ha disponible ja està activat', 'Cap habilitat per a aquesta sessió', 'Encara no hi ha servidors MCP', 'Explora', 'Comprovant què té aquesta sessió…', 'No s’ha pogut comprovar què té aquesta sessió', '{machine} està fora de línia', 'També {count} habilitats trobades a {machine}', '{agent} no les pot desactivar per sessió', 'Desactiva {item} per a aquesta sessió', 'Activa {item} per a aquesta sessió', '{item} afegit', '{item} eliminat']), restart: restart('Reiniciant…', 'No s’ha pogut reiniciar · Torna-ho a provar') },
    de: { ...base.de, ask: askWords.de, toolAsk: toolAskWords.de, offered: offeredWords.de, picker: pickerWords.de, sheet: sheet(['Diese Session bekommt', 'Für diese Session hinzugefügt', 'Für diese Session aus', 'Skill oder MCP-Server hinzufügen', 'Skills und MCP-Server suchen', 'Nichts passt zu „{query}“', 'Alles Verfügbare ist schon an', 'Keine Skills für diese Session', 'Noch keine MCP-Server', 'Durchsuchen', 'Prüfe, was diese Session bekommt…', 'Konnte nicht prüfen, was diese Session bekommt', '{machine} ist offline', 'Außerdem {count} Skills auf {machine} gefunden', '{agent} kann diese nicht pro Session ausschalten', '{item} für diese Session ausschalten', '{item} für diese Session einschalten', '{item} hinzugefügt', '{item} entfernt']), restart: restart('Wird neu gestartet…', 'Neustart fehlgeschlagen · Erneut versuchen') },
    es: { ...base.es, ask: askWords.es, toolAsk: toolAskWords.es, offered: offeredWords.es, picker: pickerWords.es, sheet: sheet(['Esta sesión tiene', 'Añadido para esta sesión', 'Desactivado para esta sesión', 'Añadir una habilidad o un servidor MCP', 'Buscar habilidades y servidores MCP', 'Nada coincide con «{query}»', 'Todo lo disponible ya está activado', 'Ninguna habilidad para esta sesión', 'Aún no hay servidores MCP', 'Explorar', 'Comprobando qué tiene esta sesión…', 'No se pudo comprobar qué tiene esta sesión', '{machine} está sin conexión', 'También {count} habilidades encontradas en {machine}', '{agent} no puede desactivarlas por sesión', 'Desactivar {item} para esta sesión', 'Activar {item} para esta sesión', '{item} añadido', '{item} quitado']), restart: restart('Reiniciando…', 'No se pudo reiniciar · Reintentar') },
    fr: { ...base.fr, ask: askWords.fr, toolAsk: toolAskWords.fr, offered: offeredWords.fr, picker: pickerWords.fr, sheet: sheet(['Cette session obtient', 'Ajouté pour cette session', 'Désactivé pour cette session', 'Ajouter une compétence ou un serveur MCP', 'Rechercher des compétences et serveurs MCP', 'Rien ne correspond à « {query} »', 'Tout ce qui est disponible est déjà activé', 'Aucune compétence pour cette session', 'Aucun serveur MCP pour l’instant', 'Parcourir', 'Vérification de ce que cette session obtient…', 'Impossible de vérifier ce que cette session obtient', '{machine} est hors ligne', 'Aussi {count} compétences trouvées sur {machine}', '{agent} ne peut pas les désactiver par session', 'Désactiver {item} pour cette session', 'Activer {item} pour cette session', '{item} ajouté', '{item} retiré']), restart: restart('Redémarrage…', 'Impossible de redémarrer · Réessayer') },
    it: { ...base.it, ask: askWords.it, toolAsk: toolAskWords.it, offered: offeredWords.it, picker: pickerWords.it, sheet: sheet(['Questa sessione ottiene', 'Aggiunto per questa sessione', 'Disattivato per questa sessione', 'Aggiungi un’abilità o un server MCP', 'Cerca abilità e server MCP', 'Nessun risultato per «{query}»', 'Tutto ciò che è disponibile è già attivo', 'Nessuna abilità per questa sessione', 'Ancora nessun server MCP', 'Sfoglia', 'Verifica di cosa ottiene questa sessione…', 'Impossibile verificare cosa ottiene questa sessione', '{machine} è offline', 'Anche {count} abilità trovate su {machine}', '{agent} non può disattivarle per sessione', 'Disattiva {item} per questa sessione', 'Attiva {item} per questa sessione', '{item} aggiunto', '{item} rimosso']), restart: restart('Riavvio…', 'Impossibile riavviare · Riprova') },
    ja: { ...base.ja, ask: askWords.ja, toolAsk: toolAskWords.ja, offered: offeredWords.ja, picker: pickerWords.ja, sheet: sheet(['このセッションで使えるもの', 'このセッションに追加', 'このセッションではオフ', 'スキルまたは MCP サーバーを追加', 'スキルと MCP サーバーを検索', '「{query}」に一致するものはありません', '利用できるものはすべてオンです', 'このセッションのスキルはありません', 'MCP サーバーはまだありません', '見る', 'このセッションの内容を確認中…', 'このセッションの内容を確認できませんでした', '{machine} はオフラインです', '{machine} で見つかったスキルがさらに {count} 件', '{agent} はセッションごとにオフにできません', 'このセッションで {item} をオフにする', 'このセッションで {item} をオンにする', '{item} を追加しました', '{item} を外しました']), restart: restart('再起動中…', '再起動できませんでした · 再試行') },
    pl: { ...base.pl, ask: askWords.pl, toolAsk: toolAskWords.pl, offered: offeredWords.pl, picker: pickerWords.pl, sheet: sheet(['Ta sesja otrzymuje', 'Dodano dla tej sesji', 'Wyłączone dla tej sesji', 'Dodaj umiejętność lub serwer MCP', 'Szukaj umiejętności i serwerów MCP', 'Nic nie pasuje do „{query}”', 'Wszystko, co dostępne, jest już włączone', 'Brak umiejętności dla tej sesji', 'Nie ma jeszcze serwerów MCP', 'Przeglądaj', 'Sprawdzanie, co otrzymuje ta sesja…', 'Nie udało się sprawdzić, co otrzymuje ta sesja', '{machine} jest offline', 'Także {count} umiejętności znalezionych na {machine}', '{agent} nie może ich wyłączać dla sesji', 'Wyłącz {item} dla tej sesji', 'Włącz {item} dla tej sesji', 'Dodano {item}', 'Usunięto {item}']), restart: restart('Ponowne uruchamianie…', 'Nie udało się uruchomić ponownie · Spróbuj ponownie') },
    pt: { ...base.pt, ask: askWords.pt, toolAsk: toolAskWords.pt, offered: offeredWords.pt, picker: pickerWords.pt, sheet: sheet(['Esta sessão recebe', 'Adicionado para esta sessão', 'Desativado para esta sessão', 'Adicionar uma habilidade ou servidor MCP', 'Pesquisar habilidades e servidores MCP', 'Nada corresponde a «{query}»', 'Tudo o que está disponível já está ativo', 'Nenhuma habilidade para esta sessão', 'Ainda não há servidores MCP', 'Explorar', 'A verificar o que esta sessão recebe…', 'Não foi possível verificar o que esta sessão recebe', '{machine} está offline', 'Mais {count} habilidades encontradas em {machine}', '{agent} não as pode desativar por sessão', 'Desativar {item} para esta sessão', 'Ativar {item} para esta sessão', '{item} adicionado', '{item} removido']), restart: restart('A reiniciar…', 'Não foi possível reiniciar · Tentar novamente') },
    ru: { ...base.ru, ask: askWords.ru, toolAsk: toolAskWords.ru, offered: offeredWords.ru, picker: pickerWords.ru, sheet: sheet(['Эта сессия получает', 'Добавлено для этой сессии', 'Отключено для этой сессии', 'Добавить навык или сервер MCP', 'Искать навыки и серверы MCP', 'Ничего не найдено по запросу «{query}»', 'Всё доступное уже включено', 'Нет навыков для этой сессии', 'Серверов MCP пока нет', 'Обзор', 'Проверяем, что получает эта сессия…', 'Не удалось проверить, что получает эта сессия', '{machine} не в сети', 'Ещё {count} навыков найдено на {machine}', '{agent} не может отключать их для сессии', 'Отключить {item} для этой сессии', 'Включить {item} для этой сессии', '{item} добавлено', '{item} убрано']), restart: restart('Перезапуск…', 'Не удалось перезапустить · Повторить') },
    zhHans: { ...base.zhHans, ask: askWords.zhHans, toolAsk: toolAskWords.zhHans, offered: offeredWords.zhHans, picker: pickerWords.zhHans, sheet: sheet(['此会话可用', '已为此会话添加', '此会话中已关闭', '添加技能或 MCP 服务器', '搜索技能和 MCP 服务器', '没有与“{query}”匹配的内容', '可用的都已开启', '此会话没有技能', '还没有 MCP 服务器', '浏览', '正在检查此会话可用的内容…', '无法检查此会话可用的内容', '{machine} 已离线', '另在 {machine} 上找到 {count} 个技能', '{agent} 无法按会话关闭这些技能', '在此会话中关闭 {item}', '在此会话中开启 {item}', '已添加 {item}', '已移除 {item}']), restart: restart('正在重启…', '无法重启 · 重试') },
    zhHant: { ...base.zhHant, ask: askWords.zhHant, toolAsk: toolAskWords.zhHant, offered: offeredWords.zhHant, picker: pickerWords.zhHant, sheet: sheet(['此工作階段可用', '已為此工作階段新增', '此工作階段中已關閉', '新增技能或 MCP 伺服器', '搜尋技能和 MCP 伺服器', '沒有與「{query}」相符的內容', '可用的都已開啟', '此工作階段沒有技能', '還沒有 MCP 伺服器', '瀏覽', '正在檢查此工作階段可用的內容…', '無法檢查此工作階段可用的內容', '{machine} 已離線', '另在 {machine} 上找到 {count} 個技能', '{agent} 無法依工作階段關閉這些技能', '在此工作階段中關閉 {item}', '在此工作階段中開啟 {item}', '已新增 {item}', '已移除 {item}']), restart: restart('正在重新啟動…', '無法重新啟動 · 重試') },
} as const;
