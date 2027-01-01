import type { SupportedLanguage } from '../_all';

/** `[with {name}, without a name]`: whose check it is stands there only where its owner may be shown. */
type Named = readonly [named: string, unnamed: string];

/** A check somebody else keeps on a chart you can both see, and the people your own check tells. */
type Words = Readonly<{
    from: Named;
    othersFailed: string;
    tellsOnly: Named;
    asked: Named;
    tellsYou: string;
    onlyOwner: Named;
    whatYouGet: string;
    ask: string;
    takeBack: string;
    stop: string;
    makeOwn: string;
    /** They see the chart, but the numbers behind it need access they don't have. */
    viewOnly: string;
    accessFailed: string;
    /** On the check's own page. */
    others: string;
    othersLine: string;
    nobody: string;
    asks: string;
    told: string;
    accept: string;
    decline: string;
    remove: string;
    onlyOwnerAnswers: string;
    /** In the Inbox. */
    question: Named;
    whatTheyGet: string;
    accepted: string;
    acceptedLine: string;
    declined: string;
    declinedLine: string;
    noticed: string;
    recovered: string;
    checkGone: string;
    requestGone: string;
    notDelivered: string;
    needsPerson: string;
    failed: string;
}>;

const WORDS: Record<SupportedLanguage, Words> = {
    en: {
        from: ['From {name}', 'From somebody else'], othersFailed: 'Other people’s checks couldn’t be loaded',
        tellsOnly: ['Tells only {name}', 'Tells only the person who set it up'],
        asked: ['You asked {name}. No answer yet.', 'You asked. No answer yet.'],
        tellsYou: 'Tells you too: the number, its limit and the chart’s last values, even if you can’t read its source. If either account is encrypted, only that it happened.',
        onlyOwner: ['Only {name} can change it.', 'Only the person who set it up can change it.'],
        whatYouGet: 'You would get the number, its limit and the chart’s last values, even if you can’t read its source. If either account is encrypted, you only hear that it happened.',
        ask: 'Ask to be told', takeBack: 'Take it back', stop: 'Stop telling me', makeOwn: 'Make my own',
        viewOnly: 'You can see this chart, but its numbers can’t be read with your access. So you can’t make your own check.',
        accessFailed: 'Couldn’t find out whether you can make your own.',
        others: 'Who else is told', othersLine: 'They get the number, its limit and the chart’s last values, even if they can’t read its source. Where an account is encrypted, they only hear that it happened.',
        nobody: 'Nobody else. People who can see this chart can ask you.',
        asks: 'Asks to be told', told: 'Is told', accept: 'Accept', decline: 'Decline', remove: 'Remove',
        onlyOwnerAnswers: 'Only the person who set it up can answer or remove somebody.',
        question: ['{name} asks to be told by your check', 'Somebody asks to be told by your check'],
        whatTheyGet: 'They would get the number, its limit and the chart’s last values, even if they can’t read its source. If either account is encrypted, they only hear that it happened.',
        accepted: 'You’ll be told from now on', acceptedLine: 'The check you asked about tells you when it happens and when it’s back to normal.',
        declined: 'You won’t be told by that check', declinedLine: 'The person who set it up said no. You can look at the chart for a check of your own.',
        noticed: 'A check on a shared chart noticed something', recovered: 'A shared chart is back to normal',
        checkGone: 'This check is gone.', requestGone: 'This question is no longer open.',
        notDelivered: 'The question didn’t arrive. Try again.', needsPerson: 'Only you can answer, in Happier on your own device.',
        failed: 'That didn’t work. Try again.',
    },
    de: {
        from: ['Von {name}', 'Von jemand anderem'], othersFailed: 'Die Prüfungen anderer konnten nicht geladen werden',
        tellsOnly: ['Sagt es nur {name}', 'Sagt es nur der Person, die sie eingerichtet hat'],
        asked: ['Du hast {name} gefragt. Noch keine Antwort.', 'Du hast gefragt. Noch keine Antwort.'],
        tellsYou: 'Sagt es auch dir: die Zahl, ihre Grenze und die letzten Werte des Diagramms, auch wenn du die Quelle nicht lesen kannst. Ist eines der beiden Konten verschlüsselt, nur dass es passiert ist.',
        onlyOwner: ['Nur {name} kann sie ändern.', 'Nur die Person, die sie eingerichtet hat, kann sie ändern.'],
        whatYouGet: 'Du würdest die Zahl, ihre Grenze und die letzten Werte des Diagramms bekommen, auch wenn du die Quelle nicht lesen kannst. Ist eines der beiden Konten verschlüsselt, erfährst du nur, dass es passiert ist.',
        ask: 'Bitten, es mir zu sagen', takeBack: 'Zurücknehmen', stop: 'Mir nichts mehr sagen', makeOwn: 'Eigene einrichten',
        viewOnly: 'Du siehst dieses Diagramm, aber mit deinem Zugang lassen sich seine Zahlen nicht lesen. Deshalb kannst du keine eigene Prüfung einrichten.',
        accessFailed: 'Es ließ sich nicht feststellen, ob du eine eigene einrichten kannst.',
        others: 'Wer es noch erfährt', othersLine: 'Sie bekommen die Zahl, ihre Grenze und die letzten Werte des Diagramms, auch wenn sie die Quelle nicht lesen können. Wo ein Konto verschlüsselt ist, erfahren sie nur, dass es passiert ist.',
        nobody: 'Niemand sonst. Wer dieses Diagramm sehen kann, kann dich fragen.',
        asks: 'Möchte es erfahren', told: 'Erfährt es', accept: 'Annehmen', decline: 'Ablehnen', remove: 'Entfernen',
        onlyOwnerAnswers: 'Nur die Person, die sie eingerichtet hat, kann antworten oder jemanden entfernen.',
        question: ['{name} möchte von deiner Prüfung Bescheid bekommen', 'Jemand möchte von deiner Prüfung Bescheid bekommen'],
        whatTheyGet: 'Die Person würde die Zahl, ihre Grenze und die letzten Werte des Diagramms bekommen, auch wenn sie die Quelle nicht lesen kann. Ist eines der beiden Konten verschlüsselt, erfährt sie nur, dass es passiert ist.',
        accepted: 'Du bekommst ab jetzt Bescheid', acceptedLine: 'Die Prüfung, nach der du gefragt hast, meldet sich, wenn es passiert und wenn wieder alles normal ist.',
        declined: 'Diese Prüfung gibt dir nicht Bescheid', declinedLine: 'Die Person, die sie eingerichtet hat, hat abgelehnt. Beim Diagramm kannst du nach einer eigenen Prüfung schauen.',
        noticed: 'Eine Prüfung eines geteilten Diagramms hat etwas bemerkt', recovered: 'Ein geteiltes Diagramm ist wieder normal',
        checkGone: 'Diese Prüfung gibt es nicht mehr.', requestGone: 'Diese Frage ist nicht mehr offen.',
        notDelivered: 'Die Frage ist nicht angekommen. Versuche es noch einmal.', needsPerson: 'Nur du kannst antworten, in Happier auf deinem eigenen Gerät.',
        failed: 'Das hat nicht geklappt. Versuche es noch einmal.',
    },
    fr: {
        from: ['De {name}', 'De quelqu’un d’autre'], othersFailed: 'Les vérifications des autres n’ont pas pu être chargées',
        tellsOnly: ['Prévient uniquement {name}', 'Prévient uniquement la personne qui l’a créée'],
        asked: ['Vous avez demandé à {name}. Pas encore de réponse.', 'Vous avez demandé. Pas encore de réponse.'],
        tellsYou: 'Vous prévient aussi : le chiffre, sa limite et les dernières valeurs du graphique, même si vous ne pouvez pas lire la source. Si l’un des deux comptes est chiffré, seulement que c’est arrivé.',
        onlyOwner: ['Elle ne peut être modifiée que par {name}.', 'Seule la personne qui l’a créée peut la modifier.'],
        whatYouGet: 'Vous recevriez le chiffre, sa limite et les dernières valeurs du graphique, même si vous ne pouvez pas lire la source. Si l’un des deux comptes est chiffré, vous apprenez seulement que c’est arrivé.',
        ask: 'Demander à être prévenu', takeBack: 'Annuler la demande', stop: 'Ne plus me prévenir', makeOwn: 'Créer la mienne',
        viewOnly: 'Vous voyez ce graphique, mais votre accès ne permet pas de lire ses chiffres. Vous ne pouvez donc pas créer votre propre vérification.',
        accessFailed: 'Impossible de savoir si vous pouvez créer la vôtre.',
        others: 'Qui d’autre est prévenu', othersLine: 'Ces personnes reçoivent le chiffre, sa limite et les dernières valeurs du graphique, même si elles ne peuvent pas lire la source. Si un compte est chiffré, elles apprennent seulement que c’est arrivé.',
        nobody: 'Personne d’autre. Ceux qui voient ce graphique peuvent vous le demander.',
        asks: 'Demande à être prévenu', told: 'Est prévenu', accept: 'Accepter', decline: 'Refuser', remove: 'Retirer',
        onlyOwnerAnswers: 'Seule la personne qui l’a créée peut répondre ou retirer quelqu’un.',
        question: ['{name} demande à être prévenu par votre vérification', 'Quelqu’un demande à être prévenu par votre vérification'],
        whatTheyGet: 'Cette personne recevrait le chiffre, sa limite et les dernières valeurs du graphique, même si elle ne peut pas lire la source. Si l’un des deux comptes est chiffré, elle apprend seulement que c’est arrivé.',
        accepted: 'Vous serez prévenu désormais', acceptedLine: 'La vérification demandée vous prévient quand cela arrive et quand tout redevient normal.',
        declined: 'Cette vérification ne vous préviendra pas', declinedLine: 'La personne qui l’a créée a refusé. Depuis le graphique, voyez si vous pouvez créer la vôtre.',
        noticed: 'Une vérification a remarqué quelque chose sur un graphique partagé', recovered: 'Un graphique partagé est revenu à la normale',
        checkGone: 'Cette vérification n’existe plus.', requestGone: 'Cette demande n’est plus ouverte.',
        notDelivered: 'La demande n’est pas arrivée. Réessayez.', needsPerson: 'Vous seul pouvez répondre, dans Happier sur votre propre appareil.',
        failed: 'Cela n’a pas fonctionné. Réessayez.',
    },
    es: {
        from: ['De {name}', 'De otra persona'], othersFailed: 'No se pudieron cargar las comprobaciones de otras personas',
        tellsOnly: ['Avisa solo a {name}', 'Avisa solo a quien la creó'],
        asked: ['Se lo pediste a {name}. Aún no hay respuesta.', 'Lo pediste. Aún no hay respuesta.'],
        tellsYou: 'También te avisa: el número, su límite y los últimos valores del gráfico, aunque no puedas leer la fuente. Si una de las dos cuentas está cifrada, solo que ocurrió.',
        onlyOwner: ['Solo {name} puede cambiarla.', 'Solo quien la creó puede cambiarla.'],
        whatYouGet: 'Recibirías el número, su límite y los últimos valores del gráfico, aunque no puedas leer la fuente. Si una de las dos cuentas está cifrada, solo sabrás que ocurrió.',
        ask: 'Pedir que me avise', takeBack: 'Retirar la petición', stop: 'Dejar de avisarme', makeOwn: 'Crear la mía',
        viewOnly: 'Puedes ver este gráfico, pero con tu acceso no se pueden leer sus números. Por eso no puedes crear tu propia comprobación.',
        accessFailed: 'No se pudo saber si puedes crear la tuya.',
        others: 'A quién más avisa', othersLine: 'Reciben el número, su límite y los últimos valores del gráfico, aunque no puedan leer la fuente. Si una cuenta está cifrada, solo saben que ocurrió.',
        nobody: 'A nadie más. Quien pueda ver este gráfico puede pedírtelo.',
        asks: 'Pide que le avise', told: 'Recibe el aviso', accept: 'Aceptar', decline: 'Rechazar', remove: 'Quitar',
        onlyOwnerAnswers: 'Solo quien la creó puede responder o quitar a alguien.',
        question: ['{name} pide que tu comprobación le avise', 'Alguien pide que tu comprobación le avise'],
        whatTheyGet: 'Recibiría el número, su límite y los últimos valores del gráfico, aunque no pueda leer la fuente. Si una de las dos cuentas está cifrada, solo sabrá que ocurrió.',
        accepted: 'A partir de ahora te avisará', acceptedLine: 'La comprobación por la que preguntaste te avisa cuando ocurre y cuando todo vuelve a la normalidad.',
        declined: 'Esa comprobación no te avisará', declinedLine: 'Quien la creó dijo que no. En el gráfico puedes ver si puedes crear la tuya.',
        noticed: 'Una comprobación notó algo en un gráfico compartido', recovered: 'Un gráfico compartido ha vuelto a la normalidad',
        checkGone: 'Esta comprobación ya no existe.', requestGone: 'Esta petición ya no está abierta.',
        notDelivered: 'La petición no llegó. Inténtalo de nuevo.', needsPerson: 'Solo tú puedes responder, en Happier en tu propio dispositivo.',
        failed: 'No funcionó. Inténtalo de nuevo.',
    },
    it: {
        from: ['Di {name}', 'Di qualcun altro'], othersFailed: 'Non è stato possibile caricare i controlli di altre persone',
        tellsOnly: ['Avvisa solo {name}', 'Avvisa solo chi l’ha creato'],
        asked: ['Hai chiesto a {name}. Ancora nessuna risposta.', 'Hai chiesto. Ancora nessuna risposta.'],
        tellsYou: 'Avvisa anche te: il numero, il suo limite e gli ultimi valori del grafico, anche se non puoi leggere la fonte. Se uno dei due account è cifrato, solo che è successo.',
        onlyOwner: ['Solo {name} può modificarlo.', 'Solo chi l’ha creato può modificarlo.'],
        whatYouGet: 'Riceveresti il numero, il suo limite e gli ultimi valori del grafico, anche se non puoi leggere la fonte. Se uno dei due account è cifrato, saprai solo che è successo.',
        ask: 'Chiedi di essere avvisato', takeBack: 'Ritira la richiesta', stop: 'Non avvisarmi più', makeOwn: 'Crea il mio',
        viewOnly: 'Puoi vedere questo grafico, ma con il tuo accesso non se ne possono leggere i numeri. Quindi non puoi creare un controllo tuo.',
        accessFailed: 'Non è stato possibile sapere se puoi crearne uno tuo.',
        others: 'Chi altro viene avvisato', othersLine: 'Ricevono il numero, il suo limite e gli ultimi valori del grafico, anche se non possono leggere la fonte. Se un account è cifrato, sanno solo che è successo.',
        nobody: 'Nessun altro. Chi può vedere questo grafico può chiedertelo.',
        asks: 'Chiede di essere avvisato', told: 'Viene avvisato', accept: 'Accetta', decline: 'Rifiuta', remove: 'Rimuovi',
        onlyOwnerAnswers: 'Solo chi l’ha creato può rispondere o rimuovere qualcuno.',
        question: ['{name} chiede di essere avvisato dal tuo controllo', 'Qualcuno chiede di essere avvisato dal tuo controllo'],
        whatTheyGet: 'Riceverebbe il numero, il suo limite e gli ultimi valori del grafico, anche se non può leggere la fonte. Se uno dei due account è cifrato, saprà solo che è successo.',
        accepted: 'D’ora in poi sarai avvisato', acceptedLine: 'Il controllo che hai chiesto ti avvisa quando succede e quando tutto torna normale.',
        declined: 'Quel controllo non ti avviserà', declinedLine: 'Chi l’ha creato ha detto di no. Dal grafico puoi vedere se puoi crearne uno tuo.',
        noticed: 'Un controllo ha notato qualcosa in un grafico condiviso', recovered: 'Un grafico condiviso è tornato normale',
        checkGone: 'Questo controllo non c’è più.', requestGone: 'Questa richiesta non è più aperta.',
        notDelivered: 'La richiesta non è arrivata. Riprova.', needsPerson: 'Solo tu puoi rispondere, in Happier sul tuo dispositivo.',
        failed: 'Non ha funzionato. Riprova.',
    },
    pt: {
        from: ['De {name}', 'De outra pessoa'], othersFailed: 'Não foi possível carregar as verificações de outras pessoas',
        tellsOnly: ['Avisa só {name}', 'Avisa só quem a criou'],
        asked: ['Pediste a {name}. Ainda sem resposta.', 'Pediste. Ainda sem resposta.'],
        tellsYou: 'Também te avisa: o número, o seu limite e os últimos valores do gráfico, mesmo que não possas ler a fonte. Se uma das duas contas for encriptada, só que aconteceu.',
        onlyOwner: ['Só {name} a pode alterar.', 'Só quem a criou a pode alterar.'],
        whatYouGet: 'Receberias o número, o seu limite e os últimos valores do gráfico, mesmo que não possas ler a fonte. Se uma das duas contas for encriptada, só ficas a saber que aconteceu.',
        ask: 'Pedir para ser avisado', takeBack: 'Retirar o pedido', stop: 'Deixar de me avisar', makeOwn: 'Criar a minha',
        viewOnly: 'Podes ver este gráfico, mas o teu acesso não permite ler os seus números. Por isso não podes criar a tua própria verificação.',
        accessFailed: 'Não foi possível saber se podes criar a tua.',
        others: 'Quem mais é avisado', othersLine: 'Recebem o número, o seu limite e os últimos valores do gráfico, mesmo que não possam ler a fonte. Se uma conta for encriptada, só ficam a saber que aconteceu.',
        nobody: 'Mais ninguém. Quem pode ver este gráfico pode pedir-te.',
        asks: 'Pede para ser avisado', told: 'É avisado', accept: 'Aceitar', decline: 'Recusar', remove: 'Remover',
        onlyOwnerAnswers: 'Só quem a criou pode responder ou remover alguém.',
        question: ['{name} pede para ser avisado pela tua verificação', 'Alguém pede para ser avisado pela tua verificação'],
        whatTheyGet: 'Receberia o número, o seu limite e os últimos valores do gráfico, mesmo que não possa ler a fonte. Se uma das duas contas for encriptada, só fica a saber que aconteceu.',
        accepted: 'A partir de agora és avisado', acceptedLine: 'A verificação que pediste avisa-te quando acontece e quando tudo volta ao normal.',
        declined: 'Essa verificação não te vai avisar', declinedLine: 'Quem a criou disse que não. No gráfico podes ver se podes criar a tua.',
        noticed: 'Uma verificação reparou em algo num gráfico partilhado', recovered: 'Um gráfico partilhado voltou ao normal',
        checkGone: 'Esta verificação já não existe.', requestGone: 'Este pedido já não está aberto.',
        notDelivered: 'O pedido não chegou. Tenta novamente.', needsPerson: 'Só tu podes responder, no Happier no teu próprio dispositivo.',
        failed: 'Não funcionou. Tenta novamente.',
    },
    ca: {
        from: ['De {name}', 'D’una altra persona'], othersFailed: 'No s’han pogut carregar les comprovacions d’altres persones',
        tellsOnly: ['Avisa només {name}', 'Avisa només qui la va crear'],
        asked: ['Ho has demanat a {name}. Encara no hi ha resposta.', 'Ho has demanat. Encara no hi ha resposta.'],
        tellsYou: 'També t’avisa: el número, el seu límit i els últims valors del gràfic, encara que no puguis llegir la font. Si un dels dos comptes està xifrat, només que ha passat.',
        onlyOwner: ['Només {name} la pot canviar.', 'Només qui la va crear la pot canviar.'],
        whatYouGet: 'Rebries el número, el seu límit i els últims valors del gràfic, encara que no puguis llegir la font. Si un dels dos comptes està xifrat, només sabràs que ha passat.',
        ask: 'Demanar que m’avisi', takeBack: 'Retirar la petició', stop: 'Deixar d’avisar-me', makeOwn: 'Crear la meva',
        viewOnly: 'Pots veure aquest gràfic, però amb el teu accés no se’n poden llegir els números. Per això no pots crear la teva pròpia comprovació.',
        accessFailed: 'No s’ha pogut saber si pots crear la teva.',
        others: 'A qui més avisa', othersLine: 'Reben el número, el seu límit i els últims valors del gràfic, encara que no puguin llegir la font. Si un compte està xifrat, només saben que ha passat.',
        nobody: 'A ningú més. Qui pot veure aquest gràfic t’ho pot demanar.',
        asks: 'Demana que l’avisi', told: 'Rep l’avís', accept: 'Acceptar', decline: 'Rebutjar', remove: 'Treure',
        onlyOwnerAnswers: 'Només qui la va crear pot respondre o treure algú.',
        question: ['{name} demana que la teva comprovació l’avisi', 'Algú demana que la teva comprovació l’avisi'],
        whatTheyGet: 'Rebria el número, el seu límit i els últims valors del gràfic, encara que no pugui llegir la font. Si un dels dos comptes està xifrat, només sabrà que ha passat.',
        accepted: 'A partir d’ara t’avisarà', acceptedLine: 'La comprovació que vas demanar t’avisa quan passa i quan tot torna a la normalitat.',
        declined: 'Aquesta comprovació no t’avisarà', declinedLine: 'Qui la va crear ha dit que no. Al gràfic pots veure si pots crear la teva.',
        noticed: 'Una comprovació ha notat alguna cosa en un gràfic compartit', recovered: 'Un gràfic compartit ha tornat a la normalitat',
        checkGone: 'Aquesta comprovació ja no existeix.', requestGone: 'Aquesta petició ja no està oberta.',
        notDelivered: 'La petició no ha arribat. Torna-ho a provar.', needsPerson: 'Només tu pots respondre, a Happier al teu propi dispositiu.',
        failed: 'No ha funcionat. Torna-ho a provar.',
    },
    pl: {
        from: ['Od: {name}', 'Od kogoś innego'], othersFailed: 'Nie udało się wczytać sprawdzeń innych osób',
        tellsOnly: ['Powiadamia tylko: {name}', 'Powiadamia tylko osobę, która je ustawiła'],
        asked: ['Prośba wysłana do: {name}. Jeszcze bez odpowiedzi.', 'Prośba wysłana. Jeszcze bez odpowiedzi.'],
        tellsYou: 'Powiadamia też Ciebie: liczba, jej limit i ostatnie wartości wykresu, nawet jeśli nie możesz odczytać źródła. Jeśli jedno z dwóch kont jest zaszyfrowane, tylko że to się stało.',
        onlyOwner: ['Zmienić je może tylko {name}.', 'Zmienić je może tylko osoba, która je ustawiła.'],
        whatYouGet: 'Wiadomość poda liczbę, jej limit i ostatnie wartości wykresu, nawet jeśli nie możesz odczytać źródła. Jeśli jedno z dwóch kont jest zaszyfrowane, powie tylko, że to się stało.',
        ask: 'Poproś o powiadamianie', takeBack: 'Wycofaj prośbę', stop: 'Nie powiadamiaj mnie', makeOwn: 'Utwórz własne',
        viewOnly: 'Widzisz ten wykres, ale Twój dostęp nie pozwala odczytać jego liczb. Dlatego nie możesz utworzyć własnego sprawdzania.',
        accessFailed: 'Nie udało się ustalić, czy możesz utworzyć własne.',
        others: 'Kto jeszcze dostaje powiadomienia', othersLine: 'Te osoby dostają liczbę, jej limit i ostatnie wartości wykresu, nawet jeśli nie mogą odczytać źródła. Jeśli konto jest zaszyfrowane, dowiadują się tylko, że to się stało.',
        nobody: 'Nikt więcej. Osoby, które widzą ten wykres, mogą Cię o to poprosić.',
        asks: 'Prosi o powiadamianie', told: 'Dostaje powiadomienia', accept: 'Zgódź się', decline: 'Odmów', remove: 'Usuń',
        onlyOwnerAnswers: 'Odpowiedzieć lub usunąć kogoś może tylko osoba, która je ustawiła.',
        question: ['{name} prosi o powiadomienia z Twojego sprawdzania', 'Ktoś prosi o powiadomienia z Twojego sprawdzania'],
        whatTheyGet: 'Ta osoba dostanie liczbę, jej limit i ostatnie wartości wykresu, nawet jeśli nie może odczytać źródła. Jeśli jedno z dwóch kont jest zaszyfrowane, dowie się tylko, że to się stało.',
        accepted: 'Od teraz będziesz dostawać powiadomienia', acceptedLine: 'Sprawdzanie, o które prosisz, da znać, gdy to się stanie i gdy wszystko wróci do normy.',
        declined: 'To sprawdzanie nie będzie Cię powiadamiać', declinedLine: 'Osoba, która je ustawiła, odmówiła. Przy wykresie zobaczysz, czy możesz utworzyć własne.',
        noticed: 'Sprawdzanie zauważyło coś na udostępnionym wykresie', recovered: 'Udostępniony wykres wrócił do normy',
        checkGone: 'Tego sprawdzania już nie ma.', requestGone: 'Ta prośba nie jest już otwarta.',
        notDelivered: 'Prośba nie dotarła. Spróbuj ponownie.', needsPerson: 'Odpowiedzieć możesz tylko Ty, w Happier na własnym urządzeniu.',
        failed: 'To się nie udało. Spróbuj ponownie.',
    },
    ru: {
        from: ['От: {name}', 'От другого человека'], othersFailed: 'Не удалось загрузить проверки других людей',
        tellsOnly: ['Сообщает только: {name}', 'Сообщает только тому, кто её создал'],
        asked: ['Запрос отправлен: {name}. Ответа пока нет.', 'Запрос отправлен. Ответа пока нет.'],
        tellsYou: 'Сообщает и вам: число, его предел и последние значения графика, даже если вы не можете читать источник. Если один из двух аккаунтов зашифрован, только то, что это случилось.',
        onlyOwner: ['Изменить её может только {name}.', 'Изменить её может только тот, кто её создал.'],
        whatYouGet: 'Вы получите число, его предел и последние значения графика, даже если не можете читать источник. Если один из двух аккаунтов зашифрован, вы узнаете только, что это случилось.',
        ask: 'Попросить сообщать мне', takeBack: 'Отозвать запрос', stop: 'Больше не сообщать мне', makeOwn: 'Создать свою',
        viewOnly: 'Вы видите этот график, но ваш доступ не позволяет читать его числа. Поэтому создать свою проверку нельзя.',
        accessFailed: 'Не удалось узнать, можете ли вы создать свою.',
        others: 'Кому ещё сообщается', othersLine: 'Они получают число, его предел и последние значения графика, даже если не могут читать источник. Если аккаунт зашифрован, они узнают только, что это случилось.',
        nobody: 'Больше никому. Те, кто видит этот график, могут вас попросить.',
        asks: 'Просит сообщать', told: 'Получает сообщения', accept: 'Принять', decline: 'Отклонить', remove: 'Убрать',
        onlyOwnerAnswers: 'Ответить или убрать кого-то может только тот, кто её создал.',
        question: ['{name} просит получать сообщения вашей проверки', 'Кто-то просит получать сообщения вашей проверки'],
        whatTheyGet: 'Человек получит число, его предел и последние значения графика, даже если не может читать источник. Если один из двух аккаунтов зашифрован, он узнает только, что это случилось.',
        accepted: 'Теперь вы будете получать сообщения', acceptedLine: 'Проверка, о которой вы просили, сообщит, когда это случится и когда всё вернётся в норму.',
        declined: 'Эта проверка не будет вам сообщать', declinedLine: 'Тот, кто её создал, отказал. На графике видно, можете ли вы создать свою.',
        noticed: 'Проверка заметила что-то на общем графике', recovered: 'Общий график вернулся в норму',
        checkGone: 'Этой проверки больше нет.', requestGone: 'Этот запрос больше не открыт.',
        notDelivered: 'Запрос не дошёл. Попробуйте ещё раз.', needsPerson: 'Ответить можете только вы, в Happier на своём устройстве.',
        failed: 'Не получилось. Попробуйте ещё раз.',
    },
    ja: {
        from: ['{name}さんから', 'ほかの人から'], othersFailed: 'ほかの人のチェックを読み込めませんでした',
        tellsOnly: ['{name}さんだけに知らせます', '設定した人だけに知らせます'],
        asked: ['{name}さんに頼みました。まだ返事はありません。', '頼みました。まだ返事はありません。'],
        tellsYou: 'あなたにも知らせます：元データを読めなくても、数値、その上限や下限、グラフの直近の値が届きます。どちらかのアカウントが暗号化されている場合は、起きたことだけが伝わります。',
        onlyOwner: ['変更できるのは{name}さんだけです。', '変更できるのは設定した人だけです。'],
        whatYouGet: '元データを読めなくても、数値、その上限や下限、グラフの直近の値が届きます。どちらかのアカウントが暗号化されている場合は、起きたことだけが伝わります。',
        ask: '知らせてもらうよう頼む', takeBack: '取り消す', stop: '知らせるのをやめる', makeOwn: '自分用に作る',
        viewOnly: 'このグラフは見られますが、あなたのアクセスでは数値を読み取れません。そのため、自分用のチェックは作れません。',
        accessFailed: '自分用に作れるかどうかを確認できませんでした。',
        others: 'ほかに知らせる人', othersLine: '元データを読めない人にも、数値、その上限や下限、グラフの直近の値が届きます。アカウントが暗号化されている場合は、起きたことだけが伝わります。',
        nobody: 'ほかにはいません。このグラフを見られる人は、あなたに頼めます。',
        asks: '知らせてほしいと頼んでいます', told: '知らせています', accept: '承諾', decline: '断る', remove: '外す',
        onlyOwnerAnswers: '答えたり外したりできるのは、設定した人だけです。',
        question: ['{name}さんがあなたのチェックから知らせてほしいと頼んでいます', '誰かがあなたのチェックから知らせてほしいと頼んでいます'],
        whatTheyGet: '元データを読めない人でも、数値、その上限や下限、グラフの直近の値が届きます。どちらかのアカウントが暗号化されている場合は、起きたことだけが伝わります。',
        accepted: 'これから知らせが届きます', acceptedLine: '頼んだチェックが、起きたときと元に戻ったときに知らせます。',
        declined: 'そのチェックからは知らせが届きません', declinedLine: '設定した人が断りました。自分用に作れるかどうかは、グラフで確認できます。',
        noticed: '共有グラフのチェックが何かに気づきました', recovered: '共有グラフが元に戻りました',
        checkGone: 'このチェックはもうありません。', requestGone: 'この依頼はもう受け付けていません。',
        notDelivered: '依頼が届きませんでした。もう一度お試しください。', needsPerson: '答えられるのはあなただけです。自分の端末のHappierで答えてください。',
        failed: 'うまくいきませんでした。もう一度お試しください。',
    },
    'zh-Hans': {
        from: ['来自 {name}', '来自其他人'], othersFailed: '无法加载其他人的检查',
        tellsOnly: ['只通知 {name}', '只通知设置它的人'],
        asked: ['你已向 {name} 提出请求，还没有答复。', '你已提出请求，还没有答复。'],
        tellsYou: '也会通知你：数字、它的界限和图表的最近数值，即使你无法读取数据源。如果两个账户中有一个已加密，只说发生了。',
        onlyOwner: ['只有 {name} 可以更改。', '只有设置它的人可以更改。'],
        whatYouGet: '即使你无法读取数据源，也会收到数字、它的界限和图表的最近数值。如果两个账户中有一个已加密，你只会知道发生了。',
        ask: '请求通知我', takeBack: '撤回请求', stop: '不再通知我', makeOwn: '创建我自己的',
        viewOnly: '你可以看到这张图表，但你的访问权限无法读取其中的数字，所以不能创建自己的检查。',
        accessFailed: '无法确认你能否创建自己的检查。',
        others: '还通知谁', othersLine: '即使无法读取数据源，他们也会收到数字、它的界限和图表的最近数值。如果有账户已加密，他们只会知道发生了。',
        nobody: '没有其他人。能看到这张图表的人可以向你提出请求。',
        asks: '请求接收通知', told: '会收到通知', accept: '接受', decline: '拒绝', remove: '移除',
        onlyOwnerAnswers: '只有设置它的人可以答复或移除某人。',
        question: ['{name} 请求接收你的检查的通知', '有人请求接收你的检查的通知'],
        whatTheyGet: '即使无法读取数据源，对方也会收到数字、它的界限和图表的最近数值。如果两个账户中有一个已加密，对方只会知道发生了。',
        accepted: '从现在起你会收到通知', acceptedLine: '你请求的检查会在事情发生时和恢复正常时通知你。',
        declined: '那个检查不会通知你', declinedLine: '设置它的人拒绝了。你可以在图表上查看能否创建自己的检查。',
        noticed: '共享图表的检查发现了情况', recovered: '共享图表已恢复正常',
        checkGone: '这个检查已不存在。', requestGone: '这个请求已不再开放。',
        notDelivered: '请求没有送达。请重试。', needsPerson: '只有你本人可以在自己设备上的 Happier 中答复。',
        failed: '没有成功。请重试。',
    },
    'zh-Hant': {
        from: ['來自 {name}', '來自其他人'], othersFailed: '無法載入其他人的檢查',
        tellsOnly: ['只通知 {name}', '只通知設定它的人'],
        asked: ['你已向 {name} 提出請求，還沒有答覆。', '你已提出請求，還沒有答覆。'],
        tellsYou: '也會通知你：數字、它的界限和圖表的最近數值，即使你無法讀取資料來源。如果兩個帳戶中有一個已加密，只說發生了。',
        onlyOwner: ['只有 {name} 可以變更。', '只有設定它的人可以變更。'],
        whatYouGet: '即使你無法讀取資料來源，也會收到數字、它的界限和圖表的最近數值。如果兩個帳戶中有一個已加密，你只會知道發生了。',
        ask: '請求通知我', takeBack: '撤回請求', stop: '不再通知我', makeOwn: '建立我自己的',
        viewOnly: '你可以看到這張圖表，但你的存取權限無法讀取其中的數字，所以不能建立自己的檢查。',
        accessFailed: '無法確認你能否建立自己的檢查。',
        others: '還通知誰', othersLine: '即使無法讀取資料來源，他們也會收到數字、它的界限和圖表的最近數值。如果有帳戶已加密，他們只會知道發生了。',
        nobody: '沒有其他人。能看到這張圖表的人可以向你提出請求。',
        asks: '請求接收通知', told: '會收到通知', accept: '接受', decline: '拒絕', remove: '移除',
        onlyOwnerAnswers: '只有設定它的人可以答覆或移除某人。',
        question: ['{name} 請求接收你的檢查的通知', '有人請求接收你的檢查的通知'],
        whatTheyGet: '即使無法讀取資料來源，對方也會收到數字、它的界限和圖表的最近數值。如果兩個帳戶中有一個已加密，對方只會知道發生了。',
        accepted: '從現在起你會收到通知', acceptedLine: '你請求的檢查會在事情發生時和恢復正常時通知你。',
        declined: '那個檢查不會通知你', declinedLine: '設定它的人拒絕了。你可以在圖表上查看能否建立自己的檢查。',
        noticed: '共享圖表的檢查發現了情況', recovered: '共享圖表已恢復正常',
        checkGone: '這個檢查已不存在。', requestGone: '這個請求已不再開放。',
        notDelivered: '請求沒有送達。請重試。', needsPerson: '只有你本人可以在自己裝置上的 Happier 中答覆。',
        failed: '沒有成功。請重試。',
    },
};

/** Somebody else's check on a chart you can see, asking it to tell you too, and the people your own check tells. */
export function sharedCheckTranslations(language: SupportedLanguage) {
    const words = WORDS[language];
    const named = ([withName, without]: Named) => ({ name }: { name: string | null }) => name ? withName.replace('{name}', () => name) : without;
    return { sharedChecks: { ...words, from: named(words.from), tellsOnly: named(words.tellsOnly), asked: named(words.asked),
        onlyOwner: named(words.onlyOwner), question: named(words.question) } };
}
