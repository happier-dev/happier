const english = {
  noTerminal: 'Pi’s native view needs a terminal. Opening Happier’s view.',
  connectedSignIn: 'Pi’s native view is unavailable with a connected sign-in. Opening Happier’s view.',
  unavailable: 'Pi’s native view is unavailable for this session. Opening Happier’s view.',
  writerOpen: 'Pi is still open in the terminal. Close it there.',
};

const notices: Readonly<Record<string, typeof english>> = {
  en: english,
  ca: {
    noTerminal: 'La interfície nativa de Pi necessita un terminal. S’obrirà la interfície de Happier.',
    connectedSignIn: 'La interfície nativa de Pi no està disponible amb un compte connectat. S’obrirà la interfície de Happier.',
    unavailable: 'La interfície nativa de Pi no està disponible per a aquesta sessió. S’obrirà la interfície de Happier.',
    writerOpen: 'Pi encara és obert al terminal. Tanca’l allà.',
  },
  de: {
    noTerminal: 'Die native Pi-Oberfläche benötigt ein Terminal. Die Happier-Oberfläche wird geöffnet.',
    connectedSignIn: 'Die native Pi-Oberfläche ist mit einem verbundenen Konto nicht verfügbar. Die Happier-Oberfläche wird geöffnet.',
    unavailable: 'Die native Pi-Oberfläche ist für diese Sitzung nicht verfügbar. Die Happier-Oberfläche wird geöffnet.',
    writerOpen: 'Pi ist noch im Terminal geöffnet. Schließe Pi dort.',
  },
  es: {
    noTerminal: 'La vista nativa de Pi necesita un terminal. Se abrirá la vista de Happier.',
    connectedSignIn: 'La vista nativa de Pi no está disponible con una cuenta conectada. Se abrirá la vista de Happier.',
    unavailable: 'La vista nativa de Pi no está disponible para esta sesión. Se abrirá la vista de Happier.',
    writerOpen: 'Pi sigue abierto en el terminal. Ciérralo allí.',
  },
  fr: {
    noTerminal: 'L’interface native de Pi nécessite un terminal. L’interface de Happier va s’ouvrir.',
    connectedSignIn: 'L’interface native de Pi est indisponible avec un compte connecté. L’interface de Happier va s’ouvrir.',
    unavailable: 'L’interface native de Pi est indisponible pour cette session. L’interface de Happier va s’ouvrir.',
    writerOpen: 'Pi est toujours ouvert dans le terminal. Ferme-le dans le terminal.',
  },
  it: {
    noTerminal: 'L’interfaccia nativa di Pi richiede un terminale. Si aprirà l’interfaccia di Happier.',
    connectedSignIn: 'L’interfaccia nativa di Pi non è disponibile con un account collegato. Si aprirà l’interfaccia di Happier.',
    unavailable: 'L’interfaccia nativa di Pi non è disponibile per questa sessione. Si aprirà l’interfaccia di Happier.',
    writerOpen: 'Pi è ancora aperto nel terminale. Chiudilo da lì.',
  },
  ja: {
    noTerminal: 'Pi のネイティブ画面にはターミナルが必要です。Happier の画面を開きます。',
    connectedSignIn: '連携アカウントでのログインでは Pi のネイティブ画面を利用できません。Happier の画面を開きます。',
    unavailable: 'このセッションでは Pi のネイティブ画面を利用できません。Happier の画面を開きます。',
    writerOpen: 'Pi はターミナルで開いたままです。ターミナルで Pi を終了してください。',
  },
  pl: {
    noTerminal: 'Natywny interfejs Pi wymaga terminala. Otworzy się interfejs Happier.',
    connectedSignIn: 'Natywny interfejs Pi jest niedostępny z połączonym kontem. Otworzy się interfejs Happier.',
    unavailable: 'Natywny interfejs Pi jest niedostępny w tej sesji. Otworzy się interfejs Happier.',
    writerOpen: 'Pi jest nadal otwarte w terminalu. Zamknij je tam.',
  },
  pt: {
    noTerminal: 'A interface nativa do Pi precisa de um terminal. A interface do Happier será aberta.',
    connectedSignIn: 'A interface nativa do Pi está indisponível com uma conta conectada. A interface do Happier será aberta.',
    unavailable: 'A interface nativa do Pi está indisponível para esta sessão. A interface do Happier será aberta.',
    writerOpen: 'O Pi ainda está aberto no terminal. Feche-o por lá.',
  },
  ru: {
    noTerminal: 'Для интерфейса Pi нужен терминал. Откроется интерфейс Happier.',
    connectedSignIn: 'Интерфейс Pi недоступен при входе через подключённую учётную запись. Откроется интерфейс Happier.',
    unavailable: 'Интерфейс Pi недоступен в этом сеансе. Откроется интерфейс Happier.',
    writerOpen: 'Pi всё ещё открыт в терминале. Закройте его там.',
  },
  'zh-Hans': {
    noTerminal: 'Pi 的原生界面需要终端。将打开 Happier 的界面。',
    connectedSignIn: '使用已连接的账号登录时无法使用 Pi 的原生界面。将打开 Happier 的界面。',
    unavailable: '此会话无法使用 Pi 的原生界面。将打开 Happier 的界面。',
    writerOpen: 'Pi 仍在终端中打开。请在终端中关闭 Pi。',
  },
  'zh-Hant': {
    noTerminal: 'Pi 的原生介面需要終端機。將開啟 Happier 的介面。',
    connectedSignIn: '使用已連結的帳號登入時無法使用 Pi 的原生介面。將開啟 Happier 的介面。',
    unavailable: '此工作階段無法使用 Pi 的原生介面。將開啟 Happier 的介面。',
    writerOpen: 'Pi 仍在終端機中開啟。請在終端機中關閉 Pi。',
  },
};

export function readPiTerminalNoticeLanguage(value: unknown): string {
  return typeof value === 'string' && Object.hasOwn(notices, value) ? value : 'en';
}

export function readPiTerminalNotices(language: unknown): Readonly<typeof english> {
  return notices[readPiTerminalNoticeLanguage(language)]!;
}
