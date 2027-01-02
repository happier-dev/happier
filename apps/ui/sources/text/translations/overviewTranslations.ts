/** Overview: what a person comes back for. “Needs you” and today's parts keep their owners' words. */
export type OverviewCopy = Readonly<{
    didntWork: string;
    cameBack: string;
    /** Nothing waits for an answer, a decision or a permission. */
    nothingNeedsYou: string;
    nothingHappened: string;
    /** `when`: the last visit in words ("Friday evening"). */
    nothingHappenedSince: (params: Readonly<{ when: string }>) => string;
    waitInInbox: (params: Readonly<{ count: number }>) => string;
    showAll: (params: Readonly<{ count: number }>) => string;
    doItNow: string;
    runningNow: string;
    /** What agents changed under a Session's own Allow. Never words that claim to be complete. */
    doneWithoutAsking: string;
    partlyDone: string;
    outcomeUnknown: string;
    /** One thing done several times. `count`: "6", or "6+" while there may be more. */
    times: (params: Readonly<{ count: string }>) => string;
    /** The person's last visit, by weekday. */
    visit: Readonly<Record<'morning' | 'afternoon' | 'evening', (params: Readonly<{ day: string }>) => string>>;
}>;

export const overviewTranslations = {
    en: {
        didntWork: 'Didn’t work', cameBack: 'Came back',
        nothingNeedsYou: 'Nothing needs you',
        nothingHappened: 'Nothing came back and nothing went wrong.',
        nothingHappenedSince: ({ when }) => `Nothing came back and nothing went wrong since ${when}.`,
        waitInInbox: ({ count }) => count === 1 ? 'One thing waits in your Inbox' : `${count} things wait in your Inbox`,
        showAll: ({ count }) => `Show all ${count}`,
        doItNow: 'Do it now', runningNow: 'Running now',
        doneWithoutAsking: 'Done without asking', partlyDone: 'Partly done', outcomeUnknown: 'Outcome unknown',
        times: ({ count }) => `${count} times`,
        visit: { morning: ({ day }) => `${day} morning`, afternoon: ({ day }) => `${day} afternoon`, evening: ({ day }) => `${day} evening` },
    },
    de: {
        didntWork: 'Hat nicht geklappt', cameBack: 'Zurückgekommen',
        nothingNeedsYou: 'Nichts wartet auf dich',
        nothingHappened: 'Nichts kam zurück und nichts ging schief.',
        nothingHappenedSince: ({ when }) => `Nichts kam zurück und nichts ging schief. Letzter Besuch: ${when}.`,
        waitInInbox: ({ count }) => count === 1 ? 'Eine Sache wartet in deinem Posteingang' : `${count} Dinge warten in deinem Posteingang`,
        showAll: ({ count }) => `Alle ${count} anzeigen`,
        doItNow: 'Jetzt ausführen', runningNow: 'Läuft jetzt',
        doneWithoutAsking: 'Ohne Rückfrage erledigt', partlyDone: 'Teilweise erledigt', outcomeUnknown: 'Ergebnis unbekannt',
        times: ({ count }) => `${count} Mal`,
        visit: { morning: ({ day }) => `${day}morgen`, afternoon: ({ day }) => `${day}nachmittag`, evening: ({ day }) => `${day}abend` },
    },
    fr: {
        didntWork: 'N’a pas marché', cameBack: 'Revenu',
        nothingNeedsYou: 'Rien ne vous attend',
        nothingHappened: 'Rien n’est revenu et rien n’a échoué.',
        nothingHappenedSince: ({ when }) => `Rien n’est revenu et rien n’a échoué. Dernière visite : ${when}.`,
        waitInInbox: ({ count }) => count === 1 ? 'Un élément attend dans votre boîte de réception' : `${count} éléments attendent dans votre boîte de réception`,
        showAll: ({ count }) => `Tout afficher (${count})`,
        doItNow: 'Lancer maintenant', runningNow: 'En cours',
        doneWithoutAsking: 'Fait sans demander', partlyDone: 'Fait en partie', outcomeUnknown: 'Résultat inconnu',
        times: ({ count }) => `${count} fois`,
        visit: { morning: ({ day }) => `${day} matin`, afternoon: ({ day }) => `${day} après-midi`, evening: ({ day }) => `${day} soir` },
    },
    es: {
        didntWork: 'No funcionó', cameBack: 'Ha vuelto',
        nothingNeedsYou: 'Nada te espera',
        nothingHappened: 'No ha vuelto nada y nada ha fallado.',
        nothingHappenedSince: ({ when }) => `No ha vuelto nada y nada ha fallado. Última visita: ${when}.`,
        waitInInbox: ({ count }) => count === 1 ? 'Una cosa espera en tu bandeja de entrada' : `${count} cosas esperan en tu bandeja de entrada`,
        showAll: ({ count }) => `Mostrar los ${count}`,
        doItNow: 'Hacerlo ahora', runningNow: 'En marcha',
        doneWithoutAsking: 'Hecho sin preguntar', partlyDone: 'Hecho en parte', outcomeUnknown: 'Resultado desconocido',
        times: ({ count }) => `${count} veces`,
        visit: { morning: ({ day }) => `${day} por la mañana`, afternoon: ({ day }) => `${day} por la tarde`, evening: ({ day }) => `${day} por la noche` },
    },
    it: {
        didntWork: 'Non riuscito', cameBack: 'Tornato',
        nothingNeedsYou: 'Niente ti aspetta',
        nothingHappened: 'Non è tornato nulla e nulla è andato storto.',
        nothingHappenedSince: ({ when }) => `Non è tornato nulla e nulla è andato storto. Ultima visita: ${when}.`,
        waitInInbox: ({ count }) => count === 1 ? 'Una cosa aspetta nella tua posta in arrivo' : `${count} cose aspettano nella tua posta in arrivo`,
        showAll: ({ count }) => `Mostra tutti (${count})`,
        doItNow: 'Fallo ora', runningNow: 'In corso',
        doneWithoutAsking: 'Fatto senza chiedere', partlyDone: 'Fatto in parte', outcomeUnknown: 'Esito sconosciuto',
        times: ({ count }) => `${count} volte`,
        visit: { morning: ({ day }) => `${day} mattina`, afternoon: ({ day }) => `${day} pomeriggio`, evening: ({ day }) => `${day} sera` },
    },
    pt: {
        didntWork: 'Não deu certo', cameBack: 'Voltou',
        nothingNeedsYou: 'Nada espera por si',
        nothingHappened: 'Nada voltou e nada correu mal.',
        nothingHappenedSince: ({ when }) => `Nada voltou e nada correu mal. Última visita: ${when}.`,
        waitInInbox: ({ count }) => count === 1 ? 'Uma coisa espera na sua caixa de entrada' : `${count} coisas esperam na sua caixa de entrada`,
        showAll: ({ count }) => `Mostrar todos (${count})`,
        doItNow: 'Fazer agora', runningNow: 'Em execução',
        doneWithoutAsking: 'Feito sem perguntar', partlyDone: 'Feito em parte', outcomeUnknown: 'Resultado desconhecido',
        times: ({ count }) => `${count} vezes`,
        visit: { morning: ({ day }) => `${day} de manhã`, afternoon: ({ day }) => `${day} à tarde`, evening: ({ day }) => `${day} à noite` },
    },
    ca: {
        didntWork: 'No ha funcionat', cameBack: 'Ha tornat',
        nothingNeedsYou: 'No t’espera res',
        nothingHappened: 'No ha tornat res i res no ha fallat.',
        nothingHappenedSince: ({ when }) => `No ha tornat res i res no ha fallat. Última visita: ${when}.`,
        waitInInbox: ({ count }) => count === 1 ? 'Una cosa espera a la teva safata d’entrada' : `${count} coses esperen a la teva safata d’entrada`,
        showAll: ({ count }) => `Mostra-ho tot (${count})`,
        doItNow: 'Fes-ho ara', runningNow: 'En marxa',
        doneWithoutAsking: 'Fet sense preguntar', partlyDone: 'Fet en part', outcomeUnknown: 'Resultat desconegut',
        times: ({ count }) => `${count} vegades`,
        visit: { morning: ({ day }) => `${day} al matí`, afternoon: ({ day }) => `${day} a la tarda`, evening: ({ day }) => `${day} al vespre` },
    },
    pl: {
        didntWork: 'Nie udało się', cameBack: 'Wróciło',
        nothingNeedsYou: 'Nic na Ciebie nie czeka',
        nothingHappened: 'Nic nie wróciło i nic się nie zepsuło.',
        nothingHappenedSince: ({ when }) => `Nic nie wróciło i nic się nie zepsuło. Ostatnia wizyta: ${when}.`,
        waitInInbox: ({ count }) => `Czeka w skrzynce: ${count}`,
        showAll: ({ count }) => `Pokaż wszystkie (${count})`,
        doItNow: 'Zrób to teraz', runningNow: 'W toku',
        doneWithoutAsking: 'Zrobione bez pytania', partlyDone: 'Zrobione częściowo', outcomeUnknown: 'Wynik nieznany',
        times: ({ count }) => `${count} razy`,
        visit: { morning: ({ day }) => `${day} rano`, afternoon: ({ day }) => `${day} po południu`, evening: ({ day }) => `${day} wieczorem` },
    },
    ru: {
        didntWork: 'Не получилось', cameBack: 'Вернулось',
        nothingNeedsYou: 'Вас ничего не ждёт',
        nothingHappened: 'Ничего не вернулось, и ничего не сломалось.',
        nothingHappenedSince: ({ when }) => `Ничего не вернулось, и ничего не сломалось. Последний визит: ${when}.`,
        waitInInbox: ({ count }) => `Ждёт во входящих: ${count}`,
        showAll: ({ count }) => `Показать все (${count})`,
        doItNow: 'Сделать сейчас', runningNow: 'Выполняется',
        doneWithoutAsking: 'Сделано без вопросов', partlyDone: 'Сделано частично', outcomeUnknown: 'Результат неизвестен',
        times: ({ count }) => `Повторов: ${count}`,
        visit: { morning: ({ day }) => `${day}, утро`, afternoon: ({ day }) => `${day}, день`, evening: ({ day }) => `${day}, вечер` },
    },
    ja: {
        didntWork: 'うまくいかなかったもの', cameBack: '戻ってきたもの',
        nothingNeedsYou: 'あなたを待っているものはありません',
        nothingHappened: '戻ってきたものも、うまくいかなかったものもありません。',
        nothingHappenedSince: ({ when }) => `${when}から、戻ってきたものも、うまくいかなかったものもありません。`,
        waitInInbox: ({ count }) => `受信トレイで ${count} 件が待っています`,
        showAll: ({ count }) => `${count} 件すべて表示`,
        doItNow: '今すぐ実行', runningNow: '実行中',
        doneWithoutAsking: '確認なしで実行したもの', partlyDone: '一部のみ完了', outcomeUnknown: '結果不明',
        times: ({ count }) => `${count} 回`,
        visit: { morning: ({ day }) => `${day}の朝`, afternoon: ({ day }) => `${day}の午後`, evening: ({ day }) => `${day}の夜` },
    },
    'zh-Hans': {
        didntWork: '没有成功', cameBack: '已交回',
        nothingNeedsYou: '没有等你处理的事',
        nothingHappened: '没有新的结果，也没有出错。',
        nothingHappenedSince: ({ when }) => `自${when}以来，没有新的结果，也没有出错。`,
        waitInInbox: ({ count }) => `收件箱里有 ${count} 件事等你处理`,
        showAll: ({ count }) => `显示全部 ${count} 项`,
        doItNow: '现在执行', runningNow: '正在执行',
        doneWithoutAsking: '未询问就完成', partlyDone: '部分完成', outcomeUnknown: '结果未知',
        times: ({ count }) => `${count} 次`,
        visit: { morning: ({ day }) => `${day}上午`, afternoon: ({ day }) => `${day}下午`, evening: ({ day }) => `${day}晚上` },
    },
    'zh-Hant': {
        didntWork: '沒有成功', cameBack: '已交回',
        nothingNeedsYou: '沒有等你處理的事',
        nothingHappened: '沒有新的結果，也沒有出錯。',
        nothingHappenedSince: ({ when }) => `自${when}以來，沒有新的結果，也沒有出錯。`,
        waitInInbox: ({ count }) => `收件匣裡有 ${count} 件事等你處理`,
        showAll: ({ count }) => `顯示全部 ${count} 項`,
        doItNow: '現在執行', runningNow: '正在執行',
        doneWithoutAsking: '未詢問就完成', partlyDone: '部分完成', outcomeUnknown: '結果未知',
        times: ({ count }) => `${count} 次`,
        visit: { morning: ({ day }) => `${day}上午`, afternoon: ({ day }) => `${day}下午`, evening: ({ day }) => `${day}晚上` },
    },
} as const satisfies Readonly<Record<string, OverviewCopy>>;
