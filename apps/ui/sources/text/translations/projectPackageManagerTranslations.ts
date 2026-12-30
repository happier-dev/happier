type RequestedVersion = { tool: string; requestedVersion: string };
type VersionDifference = RequestedVersion & { installedVersion: string };

const en = {
    note: ({ tool, requestedVersion, installedVersion }: VersionDifference) => `This project asks for ${tool} ${requestedVersion}. Running with ${installedVersion}.`,
    mismatch: ({ tool, requestedVersion, installedVersion }: VersionDifference) => `This project asks for ${tool} ${requestedVersion}. This computer has ${installedVersion}.`,
    unreadable: ({ tool, requestedVersion }: RequestedVersion) => `This project asks for ${tool} ${requestedVersion}. Couldn't read which version this computer has.`,
    remedy: ({ tool, requestedVersion }: RequestedVersion) => `Install ${tool} ${requestedVersion} on this computer, or change packageManager in package.json.`,
};

export const projectPackageManagerTranslations = {
    en,
    ca: {
        note: ({ tool, requestedVersion, installedVersion }) => `Aquest projecte demana ${tool} ${requestedVersion}. S’està executant amb la versió ${installedVersion}.`,
        mismatch: ({ tool, requestedVersion, installedVersion }) => `Aquest projecte demana ${tool} ${requestedVersion}. Aquest ordinador té la versió ${installedVersion}.`,
        unreadable: ({ tool, requestedVersion }) => `Aquest projecte demana ${tool} ${requestedVersion}. No s’ha pogut saber quina versió hi ha en aquest ordinador.`,
        remedy: ({ tool, requestedVersion }) => `Instal·la ${tool} ${requestedVersion} en aquest ordinador o canvia packageManager a package.json.`,
    },
    de: {
        note: ({ tool, requestedVersion, installedVersion }) => `Dieses Projekt verlangt ${tool} ${requestedVersion}. Es läuft mit Version ${installedVersion}.`,
        mismatch: ({ tool, requestedVersion, installedVersion }) => `Dieses Projekt verlangt ${tool} ${requestedVersion}. Auf diesem Computer ist Version ${installedVersion} installiert.`,
        unreadable: ({ tool, requestedVersion }) => `Dieses Projekt verlangt ${tool} ${requestedVersion}. Die installierte Version konnte auf diesem Computer nicht ermittelt werden.`,
        remedy: ({ tool, requestedVersion }) => `Installiere ${tool} ${requestedVersion} auf diesem Computer oder ändere packageManager in package.json.`,
    },
    es: {
        note: ({ tool, requestedVersion, installedVersion }) => `Este proyecto solicita ${tool} ${requestedVersion}. Se está ejecutando con la versión ${installedVersion}.`,
        mismatch: ({ tool, requestedVersion, installedVersion }) => `Este proyecto solicita ${tool} ${requestedVersion}. Este equipo tiene la versión ${installedVersion}.`,
        unreadable: ({ tool, requestedVersion }) => `Este proyecto pide ${tool} ${requestedVersion}. No se pudo saber qué versión tiene este equipo.`,
        remedy: ({ tool, requestedVersion }) => `Instala ${tool} ${requestedVersion} en este equipo o cambia packageManager en package.json.`,
    },
    fr: {
        note: ({ tool, requestedVersion, installedVersion }) => `Ce projet demande ${tool} ${requestedVersion}. Il s’exécute avec la version ${installedVersion}.`,
        mismatch: ({ tool, requestedVersion, installedVersion }) => `Ce projet demande ${tool} ${requestedVersion}. La version ${installedVersion} est installée sur cet ordinateur.`,
        unreadable: ({ tool, requestedVersion }) => `Ce projet demande ${tool} ${requestedVersion}. Impossible de déterminer quelle version est installée sur cet ordinateur.`,
        remedy: ({ tool, requestedVersion }) => `Installez ${tool} ${requestedVersion} sur cet ordinateur ou modifiez packageManager dans package.json.`,
    },
    it: {
        note: ({ tool, requestedVersion, installedVersion }) => `Questo progetto richiede ${tool} ${requestedVersion}. È in esecuzione con la versione ${installedVersion}.`,
        mismatch: ({ tool, requestedVersion, installedVersion }) => `Questo progetto richiede ${tool} ${requestedVersion}. Su questo computer è installata la versione ${installedVersion}.`,
        unreadable: ({ tool, requestedVersion }) => `Questo progetto richiede ${tool} ${requestedVersion}. Non è stato possibile determinare quale versione è installata su questo computer.`,
        remedy: ({ tool, requestedVersion }) => `Installa ${tool} ${requestedVersion} su questo computer o modifica packageManager in package.json.`,
    },
    ja: {
        note: ({ tool, requestedVersion, installedVersion }) => `このプロジェクトは ${tool} ${requestedVersion} を指定しています。バージョン ${installedVersion} で実行しています。`,
        mismatch: ({ tool, requestedVersion, installedVersion }) => `このプロジェクトは ${tool} ${requestedVersion} を指定しています。このコンピューターにはバージョン ${installedVersion} がインストールされています。`,
        unreadable: ({ tool, requestedVersion }) => `このプロジェクトは ${tool} ${requestedVersion} を指定しています。このコンピューターにインストールされているバージョンを確認できませんでした。`,
        remedy: ({ tool, requestedVersion }) => `このコンピューターに ${tool} ${requestedVersion} をインストールするか、package.json の packageManager を変更してください。`,
    },
    pl: {
        note: ({ tool, requestedVersion, installedVersion }) => `Ten projekt wymaga ${tool} ${requestedVersion}. Działa z wersją ${installedVersion}.`,
        mismatch: ({ tool, requestedVersion, installedVersion }) => `Ten projekt wymaga ${tool} ${requestedVersion}. Na tym komputerze jest zainstalowana wersja ${installedVersion}.`,
        unreadable: ({ tool, requestedVersion }) => `Ten projekt wymaga ${tool} ${requestedVersion}. Nie udało się ustalić, jaka wersja jest zainstalowana na tym komputerze.`,
        remedy: ({ tool, requestedVersion }) => `Zainstaluj ${tool} ${requestedVersion} na tym komputerze lub zmień pole packageManager w pliku package.json.`,
    },
    pt: {
        note: ({ tool, requestedVersion, installedVersion }) => `Este projeto pede ${tool} ${requestedVersion}. Está sendo executado com a versão ${installedVersion}.`,
        mismatch: ({ tool, requestedVersion, installedVersion }) => `Este projeto pede ${tool} ${requestedVersion}. Este computador tem a versão ${installedVersion}.`,
        unreadable: ({ tool, requestedVersion }) => `Este projeto pede ${tool} ${requestedVersion}. Não foi possível identificar qual versão está instalada neste computador.`,
        remedy: ({ tool, requestedVersion }) => `Instale ${tool} ${requestedVersion} neste computador ou altere packageManager em package.json.`,
    },
    ru: {
        note: ({ tool, requestedVersion, installedVersion }) => `В проекте указана версия ${tool} ${requestedVersion}. Выполняется с версией ${installedVersion}.`,
        mismatch: ({ tool, requestedVersion, installedVersion }) => `В проекте указана версия ${tool} ${requestedVersion}. На этом компьютере установлена версия ${installedVersion}.`,
        unreadable: ({ tool, requestedVersion }) => `В проекте указана версия ${tool} ${requestedVersion}. Не удалось определить, какая версия установлена на этом компьютере.`,
        remedy: ({ tool, requestedVersion }) => `Установите ${tool} ${requestedVersion} на этом компьютере или измените поле packageManager в package.json.`,
    },
    'zh-Hans': {
        note: ({ tool, requestedVersion, installedVersion }) => `此项目指定使用 ${tool} ${requestedVersion}。当前使用版本 ${installedVersion} 运行。`,
        mismatch: ({ tool, requestedVersion, installedVersion }) => `此项目指定使用 ${tool} ${requestedVersion}。这台电脑安装的是版本 ${installedVersion}。`,
        unreadable: ({ tool, requestedVersion }) => `此项目指定使用 ${tool} ${requestedVersion}。无法确定这台电脑安装了哪个版本。`,
        remedy: ({ tool, requestedVersion }) => `请在这台电脑上安装 ${tool} ${requestedVersion}，或修改 package.json 中的 packageManager。`,
    },
    'zh-Hant': {
        note: ({ tool, requestedVersion, installedVersion }) => `此專案指定使用 ${tool} ${requestedVersion}。目前使用版本 ${installedVersion} 執行。`,
        mismatch: ({ tool, requestedVersion, installedVersion }) => `此專案指定使用 ${tool} ${requestedVersion}。這部電腦安裝的是版本 ${installedVersion}。`,
        unreadable: ({ tool, requestedVersion }) => `此專案指定使用 ${tool} ${requestedVersion}。無法確定這部電腦安裝的是哪個版本。`,
        remedy: ({ tool, requestedVersion }) => `請在這部電腦上安裝 ${tool} ${requestedVersion}，或修改 package.json 中的 packageManager。`,
    },
} satisfies Record<string, typeof en>;
