import type { SupportedLanguage } from '../_all';

type Everyday = 'customerHelp' | 'morningSummary' | 'shopWatch' | 'notes';
/** `[what the Bot asks, what it does and where it is found]`; `{when}` is `everyMorning` or the schedule's own sentence, and `tomorrow` stands where "First time {date}" has its date. */
type StarterQuestions = Readonly<Record<Everyday, readonly [ask: string, does: string]> & { own: string; everyMorning: string; tomorrow: string }>;

const QUESTIONS: Record<SupportedLanguage, StarterQuestions> = {
    en: {
        tomorrow: 'tomorrow, {date}', everyMorning: 'every morning at {hour}', own: 'Do this {when}?',
        customerHelp: ['Look {when}?', 'I read what came in and write the answers. You find them here, and nothing is sent.'],
        morningSummary: ['Write this {when}?', 'You find it here when you get up.'],
        shopWatch: ['Look again {when}?', 'I go through your shop and only write when something is wrong.'],
        notes: ['Tidy up {when}?', 'I sort the week’s notes and update the list of what is left. You find it here.'],
    },
    fr: {
        tomorrow: 'demain, {date}', everyMorning: 'chaque matin à {hour} h', own: 'Faire ceci {when} ?',
        customerHelp: ['Regarder {when} ?', 'Je lis ce qui est arrivé et j’écris les réponses. Vous les trouvez ici, et rien n’est envoyé.'],
        morningSummary: ['Écrire ceci {when} ?', 'Vous le trouvez ici à votre réveil.'],
        shopWatch: ['Regarder à nouveau {when} ?', 'Je parcours votre boutique et je n’écris que si quelque chose ne va pas.'],
        notes: ['Ranger {when} ?', 'Je trie les notes de la semaine et je mets à jour la liste de ce qui reste. Vous la trouvez ici.'],
    },
    de: {
        tomorrow: 'morgigen {date}', everyMorning: 'jeden Morgen um {hour}', own: 'Soll ich das {when} machen?',
        customerHelp: ['Soll ich {when} nachsehen?', 'Ich lese, was hereingekommen ist, und schreibe die Antworten. Du findest sie hier, und nichts wird verschickt.'],
        morningSummary: ['Soll ich das {when} schreiben?', 'Du findest es hier, wenn du aufstehst.'],
        shopWatch: ['Soll ich {when} wieder nachsehen?', 'Ich gehe durch deinen Shop und schreibe nur, wenn etwas nicht stimmt.'],
        notes: ['Soll ich {when} aufräumen?', 'Ich sortiere die Notizen der Woche und bringe die Liste mit dem, was noch offen ist, auf den neuesten Stand. Du findest sie hier.'],
    },
    es: {
        tomorrow: 'mañana, {date}', everyMorning: 'cada mañana a las {hour}', own: '¿Hago esto {when}?',
        customerHelp: ['¿Miro {when}?', 'Leo lo que ha llegado y escribo las respuestas. Las encuentras aquí y no se envía nada.'],
        morningSummary: ['¿Escribo esto {when}?', 'Lo encuentras aquí cuando te levantas.'],
        shopWatch: ['¿Vuelvo a mirar {when}?', 'Reviso tu tienda y solo escribo cuando algo va mal.'],
        notes: ['¿Ordeno {when}?', 'Ordeno las notas de la semana y actualizo la lista de lo que queda. La encuentras aquí.'],
    },
    it: {
        tomorrow: 'domani, {date}', everyMorning: 'ogni mattina alle {hour}', own: 'Lo faccio {when}?',
        customerHelp: ['Guardo {when}?', 'Leggo ciò che è arrivato e scrivo le risposte. Le trovi qui e non viene inviato nulla.'],
        morningSummary: ['Lo scrivo {when}?', 'Lo trovi qui quando ti alzi.'],
        shopWatch: ['Guardo di nuovo {when}?', 'Controllo il tuo negozio e scrivo solo quando qualcosa non va.'],
        notes: ['Metto in ordine {when}?', 'Ordino gli appunti della settimana e aggiorno l’elenco di ciò che resta. Lo trovi qui.'],
    },
    pt: {
        tomorrow: 'amanhã, {date}', everyMorning: 'todas as manhãs às {hour}', own: 'Faço isto {when}?',
        customerHelp: ['Vejo {when}?', 'Leio o que chegou e escrevo as respostas. Encontras tudo aqui e nada é enviado.'],
        morningSummary: ['Escrevo isto {when}?', 'Encontras tudo aqui quando te levantas.'],
        shopWatch: ['Volto a ver {when}?', 'Percorro a tua loja e só escrevo quando algo está errado.'],
        notes: ['Arrumo {when}?', 'Organizo as notas da semana e atualizo a lista do que falta. Encontras tudo aqui.'],
    },
    ca: {
        tomorrow: 'demà, {date}', everyMorning: 'cada matí a les {hour}', own: 'Ho faig {when}?',
        customerHelp: ['Miro {when}?', 'Llegeixo el que ha arribat i escric les respostes. Les trobes aquí i no s’envia res.'],
        morningSummary: ['Escric això {when}?', 'Ho trobes aquí quan et lleves.'],
        shopWatch: ['Torno a mirar {when}?', 'Repasso la teva botiga i només escric quan alguna cosa va malament.'],
        notes: ['Endreço {when}?', 'Ordeno les notes de la setmana i actualitzo la llista del que queda. La trobes aquí.'],
    },
    ja: {
        tomorrow: '明日、{date}', everyMorning: '毎朝{hour}時', own: 'これを{when}に行いますか？',
        customerHelp: ['{when}に確認しますか？', '届いたものを読んで返事を書きます。返事はここで見られ、何も送信されません。'],
        morningSummary: ['{when}にこれを書きますか？', '起きたときにここで見られます。'],
        shopWatch: ['{when}にまた確認しますか？', 'ショップを見て回り、おかしいところがあるときだけ書きます。'],
        notes: ['{when}に片付けますか？', '今週のメモを整理し、残っていることのリストを更新します。ここで見られます。'],
    },
    ru: {
        tomorrow: 'завтра, {date}', everyMorning: 'каждое утро в {hour}', own: 'Делать это {when}?',
        customerHelp: ['Смотреть {when}?', 'Я читаю, что пришло, и пишу ответы. Вы найдёте их здесь, ничего не отправляется.'],
        morningSummary: ['Писать это {when}?', 'Вы найдёте это здесь, когда проснётесь.'],
        shopWatch: ['Смотреть снова {when}?', 'Я просматриваю ваш магазин и пишу, только если что-то не так.'],
        notes: ['Наводить порядок {when}?', 'Я разбираю заметки за неделю и обновляю список того, что осталось. Вы найдёте его здесь.'],
    },
    pl: {
        tomorrow: 'jutro, {date}', everyMorning: 'każdego ranka o {hour}', own: 'Robić to {when}?',
        customerHelp: ['Zaglądać {when}?', 'Czytam, co przyszło, i piszę odpowiedzi. Znajdziesz je tutaj, a nic nie zostanie wysłane.'],
        morningSummary: ['Pisać to {when}?', 'Znajdziesz to tutaj, gdy wstaniesz.'],
        shopWatch: ['Zaglądać znowu {when}?', 'Przeglądam Twój sklep i piszę tylko wtedy, gdy coś jest nie tak.'],
        notes: ['Porządkować {when}?', 'Porządkuję notatki z tygodnia i aktualizuję listę tego, co zostało. Znajdziesz ją tutaj.'],
    },
    'zh-Hans': {
        tomorrow: '明天，{date}', everyMorning: '每天早上 {hour} 点', own: '{when} 做这件事吗？',
        customerHelp: ['{when} 看一下吗？', '我会阅读收到的内容并写好回复。你可以在这里找到，不会发送任何内容。'],
        morningSummary: ['{when} 写这个吗？', '你起床时就能在这里看到。'],
        shopWatch: ['{when} 再看一次吗？', '我会查看你的商店，只在有问题时才写消息。'],
        notes: ['{when} 整理吗？', '我会整理这周的笔记，并更新未完成事项的列表。你可以在这里找到。'],
    },
    'zh-Hant': {
        tomorrow: '明天，{date}', everyMorning: '每天早上 {hour} 點', own: '{when} 做這件事嗎？',
        customerHelp: ['{when} 看一下嗎？', '我會閱讀收到的內容並寫好回覆。你可以在這裡找到，不會傳送任何內容。'],
        morningSummary: ['{when} 寫這個嗎？', '你起床時就能在這裡看到。'],
        shopWatch: ['{when} 再看一次嗎？', '我會查看你的商店，只在有問題時才寫訊息。'],
        notes: ['{when} 整理嗎？', '我會整理這週的筆記，並更新未完成事項的清單。你可以在這裡找到。'],
    },
};

/** What a new Bot's card asks about its first Automation: the moment as a question, and what happens then. */
export function botStarterQuestionTranslations(language: SupportedLanguage) {
    const words = QUESTIONS[language];
    const asks = (text: string) => ({ when }: { when: string }) => text.replace('{when}', () => when);
    const everyday = (key: Everyday) => ({ ask: asks(words[key][0]), does: words[key][1] });
    return {
        everyMorning: ({ hour }: { hour: number }) => words.everyMorning.replace('{hour}', () => String(hour)),
        tomorrow: ({ date }: { date: string }) => words.tomorrow.replace('{date}', () => date),
        own: asks(words.own),
        customerHelp: everyday('customerHelp'), morningSummary: everyday('morningSummary'), shopWatch: everyday('shopWatch'), notes: everyday('notes'),
    };
}
