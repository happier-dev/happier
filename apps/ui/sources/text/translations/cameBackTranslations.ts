/** What came back (one part, used wherever a result is shown small): what a result is, how it opens, why a file wasn't kept. */
type CameBackCopy = Readonly<{
    open: Readonly<{ page: string; picture: string; document: string; table: string; file: string; link: string }>;
    kind: Readonly<{ page: string; picture: string; document: string; table: string; file: string; preview: string; pullRequest: string }>;
    /** The person pressed it and it didn't open: said by the Artifact page for every document. */
    couldNotOpen: Readonly<{ page: string; picture: string; document: string; file: string; other: string }>;
    /** A file an older worker only named: it opens while that computer answers. */
    onWorkersComputer: string;
    notKept: Readonly<{ outside: string; missing: string; unreachable: string; somebodyElse: string; locked: string; other: string }>;
}>;

export const cameBackTranslations = {
    en: {
        open: { page: 'Open the page', picture: 'Open the picture', document: 'Open the document', table: 'Open the table', file: 'Open the file', link: 'Open' },
        kind: { page: 'Web page', picture: 'Picture', document: 'Document', table: 'Table', file: 'File', preview: 'Preview', pullRequest: 'Pull request' },
        couldNotOpen: { page: 'Couldn’t open this page', picture: 'Couldn’t open this picture', document: 'Couldn’t open this document', file: 'Couldn’t open this file', other: 'Couldn’t open this' },
        onWorkersComputer: 'On the worker’s computer',
        notKept: {
            outside: 'Not kept. Only files and web pages in the worker’s folder can be. Ask it to put this there and send it again.',
            missing: 'Not kept. The file wasn’t there. Ask the worker to send it again.',
            unreachable: 'Not kept. The worker’s computer couldn’t be read. Ask the worker to send it again.',
            somebodyElse: 'Not kept. Somebody else asked for this, so it doesn’t go into your account.',
            locked: 'Not kept. It couldn’t be encrypted for your account. Ask the worker to send it again.',
            other: 'Not kept. Ask the worker to send it again.',
        },
    },
    de: {
        open: { page: 'Seite öffnen', picture: 'Bild öffnen', document: 'Dokument öffnen', table: 'Tabelle öffnen', file: 'Datei öffnen', link: 'Öffnen' },
        kind: { page: 'Webseite', picture: 'Bild', document: 'Dokument', table: 'Tabelle', file: 'Datei', preview: 'Vorschau', pullRequest: 'Pull Request' },
        couldNotOpen: { page: 'Diese Seite ließ sich nicht öffnen', picture: 'Dieses Bild ließ sich nicht öffnen', document: 'Dieses Dokument ließ sich nicht öffnen', file: 'Diese Datei ließ sich nicht öffnen', other: 'Das ließ sich nicht öffnen' },
        onWorkersComputer: 'Auf dem Computer des Workers',
        notKept: {
            outside: 'Nicht aufbewahrt. Das geht nur mit Dateien und Webseiten im Ordner des Workers. Bitte ihn, sie dort abzulegen und noch einmal zu senden.',
            missing: 'Nicht aufbewahrt. Die Datei war nicht da. Bitte den Worker, sie noch einmal zu senden.',
            unreachable: 'Nicht aufbewahrt. Der Computer des Workers war nicht lesbar. Bitte den Worker, sie noch einmal zu senden.',
            somebodyElse: 'Nicht aufbewahrt. Jemand anderes hat darum gebeten, darum kommt es nicht in dein Konto.',
            locked: 'Nicht aufbewahrt. Es konnte nicht für dein Konto verschlüsselt werden. Bitte den Worker, es noch einmal zu senden.',
            other: 'Nicht aufbewahrt. Bitte den Worker, es noch einmal zu senden.',
        },
    },
    es: {
        open: { page: 'Abrir la página', picture: 'Abrir la imagen', document: 'Abrir el documento', table: 'Abrir la tabla', file: 'Abrir el archivo', link: 'Abrir' },
        kind: { page: 'Página web', picture: 'Imagen', document: 'Documento', table: 'Tabla', file: 'Archivo', preview: 'Vista previa', pullRequest: 'Pull request' },
        couldNotOpen: { page: 'No se pudo abrir esta página', picture: 'No se pudo abrir esta imagen', document: 'No se pudo abrir este documento', file: 'No se pudo abrir este archivo', other: 'No se pudo abrir' },
        onWorkersComputer: 'En el ordenador del worker',
        notKept: {
            outside: 'No se guardó. Solo se guardan archivos y páginas de la carpeta del worker. Pídele que lo ponga ahí y lo envíe de nuevo.',
            missing: 'No se guardó. El archivo no estaba. Pide al worker que lo envíe de nuevo.',
            unreachable: 'No se guardó. No se pudo leer el ordenador del worker. Pídele que lo envíe de nuevo.',
            somebodyElse: 'No se guardó. Lo pidió otra persona, así que no va a tu cuenta.',
            locked: 'No se guardó. No se pudo cifrar para tu cuenta. Pide al worker que lo envíe de nuevo.',
            other: 'No se guardó. Pide al worker que lo envíe de nuevo.',
        },
    },
    fr: {
        open: { page: 'Ouvrir la page', picture: 'Ouvrir l’image', document: 'Ouvrir le document', table: 'Ouvrir le tableau', file: 'Ouvrir le fichier', link: 'Ouvrir' },
        kind: { page: 'Page web', picture: 'Image', document: 'Document', table: 'Tableau', file: 'Fichier', preview: 'Aperçu', pullRequest: 'Pull request' },
        couldNotOpen: { page: 'Impossible d’ouvrir cette page', picture: 'Impossible d’ouvrir cette image', document: 'Impossible d’ouvrir ce document', file: 'Impossible d’ouvrir ce fichier', other: 'Impossible d’ouvrir ceci' },
        onWorkersComputer: 'Sur l’ordinateur du worker',
        notKept: {
            outside: 'Non conservé. Seuls les fichiers et pages du dossier du worker peuvent l’être. Demande-lui de l’y placer et de le renvoyer.',
            missing: 'Non conservé. Le fichier n’était pas là. Demande au worker de le renvoyer.',
            unreachable: 'Non conservé. L’ordinateur du worker n’a pas pu être lu. Demande-lui de le renvoyer.',
            somebodyElse: 'Non conservé. Quelqu’un d’autre l’a demandé, il ne va donc pas dans ton compte.',
            locked: 'Non conservé. Il n’a pas pu être chiffré pour ton compte. Demande au worker de le renvoyer.',
            other: 'Non conservé. Demande au worker de le renvoyer.',
        },
    },
    it: {
        open: { page: 'Apri la pagina', picture: 'Apri l’immagine', document: 'Apri il documento', table: 'Apri la tabella', file: 'Apri il file', link: 'Apri' },
        kind: { page: 'Pagina web', picture: 'Immagine', document: 'Documento', table: 'Tabella', file: 'File', preview: 'Anteprima', pullRequest: 'Pull request' },
        couldNotOpen: { page: 'Impossibile aprire questa pagina', picture: 'Impossibile aprire questa immagine', document: 'Impossibile aprire questo documento', file: 'Impossibile aprire questo file', other: 'Impossibile aprirlo' },
        onWorkersComputer: 'Sul computer del worker',
        notKept: {
            outside: 'Non conservato. Si conservano solo file e pagine nella cartella del worker. Chiedigli di metterlo lì e inviarlo di nuovo.',
            missing: 'Non conservato. Il file non c’era. Chiedi al worker di inviarlo di nuovo.',
            unreachable: 'Non conservato. Il computer del worker non era leggibile. Chiedigli di inviarlo di nuovo.',
            somebodyElse: 'Non conservato. L’ha chiesto un’altra persona, quindi non va nel tuo account.',
            locked: 'Non conservato. Non è stato possibile cifrarlo per il tuo account. Chiedi al worker di inviarlo di nuovo.',
            other: 'Non conservato. Chiedi al worker di inviarlo di nuovo.',
        },
    },
    pt: {
        open: { page: 'Abrir a página', picture: 'Abrir a imagem', document: 'Abrir o documento', table: 'Abrir a tabela', file: 'Abrir o arquivo', link: 'Abrir' },
        kind: { page: 'Página web', picture: 'Imagem', document: 'Documento', table: 'Tabela', file: 'Arquivo', preview: 'Prévia', pullRequest: 'Pull request' },
        couldNotOpen: { page: 'Não foi possível abrir esta página', picture: 'Não foi possível abrir esta imagem', document: 'Não foi possível abrir este documento', file: 'Não foi possível abrir este arquivo', other: 'Não foi possível abrir' },
        onWorkersComputer: 'No computador do worker',
        notKept: {
            outside: 'Não foi guardado. Só arquivos e páginas na pasta do worker podem ser. Peça que ele o coloque lá e envie de novo.',
            missing: 'Não foi guardado. O arquivo não estava lá. Peça ao worker para enviá-lo de novo.',
            unreachable: 'Não foi guardado. Não foi possível ler o computador do worker. Peça que ele o envie de novo.',
            somebodyElse: 'Não foi guardado. Foi outra pessoa que pediu, por isso não vai para a sua conta.',
            locked: 'Não foi guardado. Não foi possível criptografá-lo para a sua conta. Peça ao worker para enviá-lo de novo.',
            other: 'Não foi guardado. Peça ao worker para enviá-lo de novo.',
        },
    },
    ca: {
        open: { page: 'Obre la pàgina', picture: 'Obre la imatge', document: 'Obre el document', table: 'Obre la taula', file: 'Obre el fitxer', link: 'Obre' },
        kind: { page: 'Pàgina web', picture: 'Imatge', document: 'Document', table: 'Taula', file: 'Fitxer', preview: 'Previsualització', pullRequest: 'Pull request' },
        couldNotOpen: { page: 'No s’ha pogut obrir aquesta pàgina', picture: 'No s’ha pogut obrir aquesta imatge', document: 'No s’ha pogut obrir aquest document', file: 'No s’ha pogut obrir aquest fitxer', other: 'No s’ha pogut obrir' },
        onWorkersComputer: 'A l’ordinador del worker',
        notKept: {
            outside: 'No s’ha desat. Només es desen fitxers i pàgines de la carpeta del worker. Demana-li que l’hi posi i el torni a enviar.',
            missing: 'No s’ha desat. El fitxer no hi era. Demana al worker que el torni a enviar.',
            unreachable: 'No s’ha desat. No s’ha pogut llegir l’ordinador del worker. Demana-li que el torni a enviar.',
            somebodyElse: 'No s’ha desat. Ho ha demanat una altra persona, i per això no va al teu compte.',
            locked: 'No s’ha desat. No s’ha pogut xifrar per al teu compte. Demana al worker que el torni a enviar.',
            other: 'No s’ha desat. Demana al worker que el torni a enviar.',
        },
    },
    pl: {
        open: { page: 'Otwórz stronę', picture: 'Otwórz obraz', document: 'Otwórz dokument', table: 'Otwórz tabelę', file: 'Otwórz plik', link: 'Otwórz' },
        kind: { page: 'Strona internetowa', picture: 'Obraz', document: 'Dokument', table: 'Tabela', file: 'Plik', preview: 'Podgląd', pullRequest: 'Pull request' },
        couldNotOpen: { page: 'Nie udało się otworzyć tej strony', picture: 'Nie udało się otworzyć tego obrazu', document: 'Nie udało się otworzyć tego dokumentu', file: 'Nie udało się otworzyć tego pliku', other: 'Nie udało się tego otworzyć' },
        onWorkersComputer: 'Na komputerze workera',
        notKept: {
            outside: 'Nie zachowano. Można zachować tylko pliki i strony z folderu workera. Poproś, aby umieścił go tam i wysłał ponownie.',
            missing: 'Nie zachowano. Pliku tam nie było. Poproś workera, aby wysłał go ponownie.',
            unreachable: 'Nie zachowano. Nie udało się odczytać komputera workera. Poproś, aby wysłał go ponownie.',
            somebodyElse: 'Nie zachowano. Poprosił o to ktoś inny, więc nie trafia na twoje konto.',
            locked: 'Nie zachowano. Nie udało się zaszyfrować go dla twojego konta. Poproś workera, aby wysłał go ponownie.',
            other: 'Nie zachowano. Poproś workera, aby wysłał to ponownie.',
        },
    },
    ru: {
        open: { page: 'Открыть страницу', picture: 'Открыть картинку', document: 'Открыть документ', table: 'Открыть таблицу', file: 'Открыть файл', link: 'Открыть' },
        kind: { page: 'Веб-страница', picture: 'Картинка', document: 'Документ', table: 'Таблица', file: 'Файл', preview: 'Предпросмотр', pullRequest: 'Pull request' },
        couldNotOpen: { page: 'Не удалось открыть эту страницу', picture: 'Не удалось открыть эту картинку', document: 'Не удалось открыть этот документ', file: 'Не удалось открыть этот файл', other: 'Не удалось открыть' },
        onWorkersComputer: 'На компьютере исполнителя',
        notKept: {
            outside: 'Не сохранено. Сохраняются только файлы и страницы из папки исполнителя. Попросите его положить файл туда и отправить снова.',
            missing: 'Не сохранено. Файла там не было. Попросите исполнителя отправить его снова.',
            unreachable: 'Не сохранено. Компьютер исполнителя не удалось прочитать. Попросите отправить файл снова.',
            somebodyElse: 'Не сохранено. Об этом попросил другой человек, поэтому в ваш аккаунт это не попадает.',
            locked: 'Не сохранено. Не удалось зашифровать это для вашего аккаунта. Попросите исполнителя отправить снова.',
            other: 'Не сохранено. Попросите исполнителя отправить снова.',
        },
    },
    ja: {
        open: { page: 'ページを開く', picture: '画像を開く', document: 'ドキュメントを開く', table: '表を開く', file: 'ファイルを開く', link: '開く' },
        kind: { page: 'Webページ', picture: '画像', document: 'ドキュメント', table: '表', file: 'ファイル', preview: 'プレビュー', pullRequest: 'プルリクエスト' },
        couldNotOpen: { page: 'このページを開けませんでした', picture: 'この画像を開けませんでした', document: 'このドキュメントを開けませんでした', file: 'このファイルを開けませんでした', other: '開けませんでした' },
        onWorkersComputer: 'ワーカーのコンピューター上',
        notKept: {
            outside: '保存されませんでした。保存できるのはワーカーのフォルダー内のファイルとページだけです。そこに置いてもう一度送るよう頼んでください。',
            missing: '保存されませんでした。ファイルがありませんでした。もう一度送るようワーカーに頼んでください。',
            unreachable: '保存されませんでした。ワーカーのコンピューターを読み取れませんでした。もう一度送るよう頼んでください。',
            somebodyElse: '保存されませんでした。別の人が依頼したものなので、あなたのアカウントには入りません。',
            locked: '保存されませんでした。あなたのアカウント用に暗号化できませんでした。もう一度送るようワーカーに頼んでください。',
            other: '保存されませんでした。もう一度送るようワーカーに頼んでください。',
        },
    },
    'zh-Hans': {
        open: { page: '打开网页', picture: '打开图片', document: '打开文档', table: '打开表格', file: '打开文件', link: '打开' },
        kind: { page: '网页', picture: '图片', document: '文档', table: '表格', file: '文件', preview: '预览', pullRequest: '拉取请求' },
        couldNotOpen: { page: '无法打开此网页', picture: '无法打开此图片', document: '无法打开此文档', file: '无法打开此文件', other: '无法打开' },
        onWorkersComputer: '在工作会话的电脑上',
        notKept: {
            outside: '未保存。只能保存工作会话文件夹中的文件和网页。请让它放到那里再发送一次。',
            missing: '未保存。文件不在那里。请让工作会话再发送一次。',
            unreachable: '未保存。无法读取工作会话的电脑。请让它再发送一次。',
            somebodyElse: '未保存。这是别人要求的，所以不会进入你的账户。',
            locked: '未保存。无法为你的账户加密。请让工作会话再发送一次。',
            other: '未保存。请让工作会话再发送一次。',
        },
    },
    'zh-Hant': {
        open: { page: '開啟網頁', picture: '開啟圖片', document: '開啟文件', table: '開啟表格', file: '開啟檔案', link: '開啟' },
        kind: { page: '網頁', picture: '圖片', document: '文件', table: '表格', file: '檔案', preview: '預覽', pullRequest: '拉取請求' },
        couldNotOpen: { page: '無法開啟此網頁', picture: '無法開啟此圖片', document: '無法開啟此文件', file: '無法開啟此檔案', other: '無法開啟' },
        onWorkersComputer: '在工作階段的電腦上',
        notKept: {
            outside: '未保存。只能保存工作階段資料夾中的檔案和網頁。請讓它放到那裡再傳送一次。',
            missing: '未保存。檔案不在那裡。請讓工作階段再傳送一次。',
            unreachable: '未保存。無法讀取工作階段的電腦。請讓它再傳送一次。',
            somebodyElse: '未保存。這是別人要求的，所以不會進入你的帳戶。',
            locked: '未保存。無法為你的帳戶加密。請讓工作階段再傳送一次。',
            other: '未保存。請讓工作階段再傳送一次。',
        },
    },
} satisfies Record<string, CameBackCopy>;
