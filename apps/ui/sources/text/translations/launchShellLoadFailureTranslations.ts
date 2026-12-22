import type { SupportedLanguage } from '../_all';

/**
 * The web launch shell's one failure: the App's code didn't load, so nothing of the app can speak yet. The shell
 * (`boot/launchShellLoadFailure.web.ts`, inlined into `public/index.html`) carries these few words itself and picks
 * them by the device's language, the app's own rule before an Account's preference is known.
 */
type Copy = Readonly<{ title: string; body: string; retry: string }>;

export const launchShellLoadFailureTranslations = {
  en: { title: 'Happier couldn’t load', body: 'Check your connection, then try again.', retry: 'Try again' },
  ru: { title: 'Не удалось загрузить Happier', body: 'Проверьте подключение и попробуйте ещё раз.', retry: 'Повторить' },
  pl: { title: 'Nie udało się wczytać Happier', body: 'Sprawdź połączenie i spróbuj ponownie.', retry: 'Spróbuj ponownie' },
  es: { title: 'Happier no se pudo cargar', body: 'Comprueba tu conexión y vuelve a intentarlo.', retry: 'Reintentar' },
  fr: { title: 'Impossible de charger Happier', body: 'Vérifie ta connexion, puis réessaie.', retry: 'Réessayer' },
  it: { title: 'Impossibile caricare Happier', body: 'Controlla la connessione, poi riprova.', retry: 'Riprova' },
  pt: { title: 'Não foi possível carregar o Happier', body: 'Verifique a sua ligação e tente novamente.', retry: 'Tentar novamente' },
  ca: { title: 'No s’ha pogut carregar Happier', body: 'Comprova la connexió i torna-ho a provar.', retry: 'Torna-ho a provar' },
  de: { title: 'Happier konnte nicht geladen werden', body: 'Prüfe deine Verbindung und versuche es erneut.', retry: 'Erneut versuchen' },
  'zh-Hans': { title: 'Happier 无法加载', body: '请检查网络连接，然后重试。', retry: '重试' },
  'zh-Hant': { title: 'Happier 無法載入', body: '請檢查網路連線，然後重試。', retry: '重試' },
  ja: { title: 'Happier を読み込めませんでした', body: '接続を確認してから、もう一度お試しください。', retry: '再試行' },
} as const satisfies Record<SupportedLanguage, Copy>;
