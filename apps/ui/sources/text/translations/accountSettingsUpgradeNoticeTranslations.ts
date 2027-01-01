import type { SupportedLanguage } from '../_all';

const en = {
    title: 'Some older Account Settings could not be moved',
    changed: 'Account Settings changed during the upgrade.',
    refused: 'Your Home declined the upgrade.',
    unavailable: 'The App could not read or move the older settings.',
    retained: 'Your data is still saved in Settings. The App will try again when you next open this Account.',
};

export const accountSettingsUpgradeNoticeTranslations: Record<SupportedLanguage, typeof en> = {
    en,
    ca: { title: "No s'han pogut traslladar alguns paràmetres antics del compte", changed: "Els paràmetres del compte han canviat durant l'actualització.", refused: "El teu Home ha rebutjat l'actualització.", unavailable: "L'aplicació no ha pogut llegir o traslladar els paràmetres antics.", retained: "Les dades continuen desades als paràmetres. L'aplicació ho tornarà a provar quan obris aquest compte." },
    de: { title: 'Einige ältere Kontoeinstellungen konnten nicht übernommen werden', changed: 'Die Kontoeinstellungen haben sich während des Upgrades geändert.', refused: 'Dein Home hat das Upgrade abgelehnt.', unavailable: 'Die App konnte die älteren Einstellungen nicht lesen oder übernehmen.', retained: 'Deine Daten sind weiterhin in den Einstellungen gespeichert. Die App versucht es erneut, wenn du dieses Konto wieder öffnest.' },
    es: { title: 'No se pudieron trasladar algunos ajustes antiguos de la cuenta', changed: 'Los ajustes de la cuenta cambiaron durante la actualización.', refused: 'Tu Home rechazó la actualización.', unavailable: 'La aplicación no pudo leer o trasladar los ajustes antiguos.', retained: 'Tus datos siguen guardados en los ajustes. La aplicación volverá a intentarlo la próxima vez que abras esta cuenta.' },
    fr: { title: "Certains anciens réglages du compte n’ont pas pu être transférés", changed: "Les réglages du compte ont changé pendant la mise à jour.", refused: "Ton Home a refusé la mise à jour.", unavailable: "L’application n’a pas pu lire ou transférer les anciens réglages.", retained: "Tes données sont toujours enregistrées dans les réglages. L’application réessaiera à la prochaine ouverture de ce compte." },
    it: { title: 'Non è stato possibile trasferire alcune impostazioni precedenti dell’account', changed: 'Le impostazioni dell’account sono cambiate durante l’aggiornamento.', refused: 'Il tuo Home ha rifiutato l’aggiornamento.', unavailable: 'L’app non ha potuto leggere o trasferire le impostazioni precedenti.', retained: 'I dati sono ancora salvati nelle impostazioni. L’app riproverà alla prossima apertura del conto.' },
    ja: { title: '以前のアカウント設定の一部を移行できませんでした', changed: '更新中にアカウント設定が変更されました。', refused: 'Home が更新を拒否しました。', unavailable: 'アプリは以前の設定を読み取るか移行することができませんでした。', retained: 'データは設定に保存されています。次回このアカウントを開くと、アプリが再試行します。' },
    pl: { title: 'Nie udało się przenieść niektórych starszych ustawień konta', changed: 'Ustawienia konta zmieniły się podczas aktualizacji.', refused: 'Twój Home odrzucił aktualizację.', unavailable: 'Aplikacja nie mogła odczytać lub przenieść starszych ustawień.', retained: 'Dane nadal są zapisane w ustawieniach. Aplikacja spróbuje ponownie przy następnym otwarciu konta.' },
    pt: { title: 'Não foi possível mover algumas configurações antigas da conta', changed: 'As configurações da conta mudaram durante a atualização.', refused: 'Seu Home recusou a atualização.', unavailable: 'O aplicativo não conseguiu ler ou mover as configurações antigas.', retained: 'Seus dados continuam salvos nas configurações. O aplicativo tentará novamente quando você abrir esta conta.' },
    ru: { title: 'Не удалось перенести некоторые прежние настройки аккаунта', changed: 'Настройки аккаунта изменились во время обновления.', refused: 'Ваш Home отклонил обновление.', unavailable: 'Приложению не удалось прочитать или перенести прежние настройки.', retained: 'Ваши данные по-прежнему сохранены в настройках. Приложение повторит попытку при следующем открытии аккаунта.' },
    'zh-Hans': { title: '部分旧账户设置未能迁移', changed: '升级期间账户设置发生了变化。', refused: '你的 Home 拒绝了此次升级。', unavailable: '应用无法读取或迁移旧设置。', retained: '你的数据仍保存在设置中。下次打开此账户时，应用将重试。' },
    'zh-Hant': { title: '部分舊帳戶設定無法移轉', changed: '升級期間帳戶設定發生了變更。', refused: '你的 Home 拒絕了此次升級。', unavailable: '應用程式無法讀取或移轉舊設定。', retained: '你的資料仍儲存在設定中。下次開啟此帳戶時，應用程式會重試。' },
};

export const retainedAccountSettingsSecretUnavailableTranslations: Record<SupportedLanguage, string> = {
    en: 'Its key is missing or couldn’t be moved to Saved Secrets. This item stays in your settings.',
    ca: 'La seva clau falta o no s’ha pogut traslladar als secrets desats. Aquest element continua als teus paràmetres.',
    de: 'Der Schlüssel fehlt oder konnte nicht in die gespeicherten Secrets übernommen werden. Dieses Element bleibt in deinen Einstellungen.',
    es: 'Su clave falta o no se pudo trasladar a los secretos guardados. Este elemento sigue en tus ajustes.',
    fr: 'Sa clé manque ou n’a pas pu être transférée dans les secrets enregistrés. Cet élément reste dans tes réglages.',
    it: 'La sua chiave manca o non è stato possibile trasferirla nei segreti salvati. Questo elemento resta nelle tue impostazioni.',
    ja: 'キーが見つからないか、保存済みシークレットに移行できませんでした。この項目は設定に残っています。',
    pl: 'Brakuje klucza lub nie udało się go przenieść do zapisanych sekretów. Ten element pozostaje w ustawieniach.',
    pt: 'A chave está ausente ou não pôde ser movida para os segredos salvos. Este item continua nas suas configurações.',
    ru: 'Ключ отсутствует или его не удалось перенести в сохранённые секреты. Этот элемент остаётся в настройках.',
    'zh-Hans': '其密钥缺失或未能移至已保存的密钥。此项目仍保留在设置中。',
    'zh-Hant': '其密鑰遺失或無法移至已儲存的密鑰。此項目仍保留在設定中。',
};
