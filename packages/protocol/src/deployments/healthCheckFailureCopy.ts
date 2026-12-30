import type { HealthCheckFailureFactV1 } from './healthCheckFailureFactV1.js';

type Copy = {
    causeAnswered(values: { status: string; expected: string }): string;
    causeKeywordMissing: string;
};

/** Shared with the check page. Notice producers use the default locale of their existing copy. */
export const HEALTH_CHECK_FAILURE_COPY = {
    en: { causeAnswered: ({ status, expected }) => `Answers ${status}, expected ${expected}`, causeKeywordMissing: 'The expected text isn’t in the page' },
    ca: { causeAnswered: ({ status, expected }) => `Respon ${status}, s’esperava ${expected}`, causeKeywordMissing: 'El text esperat no és a la pàgina' },
    de: { causeAnswered: ({ status, expected }) => `Antwortet ${status}, erwartet ${expected}`, causeKeywordMissing: 'Der erwartete Text steht nicht auf der Seite' },
    es: { causeAnswered: ({ status, expected }) => `Responde ${status}, se esperaba ${expected}`, causeKeywordMissing: 'El texto esperado no está en la página' },
    fr: { causeAnswered: ({ status, expected }) => `Répond ${status}, attendu ${expected}`, causeKeywordMissing: 'Le texte attendu n’est pas dans la page' },
    it: { causeAnswered: ({ status, expected }) => `Risponde ${status}, atteso ${expected}`, causeKeywordMissing: 'Il testo atteso non è nella pagina' },
    ja: { causeAnswered: ({ status, expected }) => `応答 ${status}、期待値 ${expected}`, causeKeywordMissing: '期待したテキストがページにありません' },
    pl: { causeAnswered: ({ status, expected }) => `Odpowiada ${status}, oczekiwano ${expected}`, causeKeywordMissing: 'Oczekiwanego tekstu nie ma na stronie' },
    pt: { causeAnswered: ({ status, expected }) => `Responde ${status}, esperado ${expected}`, causeKeywordMissing: 'O texto esperado não está na página' },
    ru: { causeAnswered: ({ status, expected }) => `Отвечает ${status}, ожидалось ${expected}`, causeKeywordMissing: 'Ожидаемого текста нет на странице' },
    'zh-Hans': { causeAnswered: ({ status, expected }) => `响应 ${status}，期望 ${expected}`, causeKeywordMissing: '页面中没有期望的文本' },
} satisfies Record<string, Copy>;

const noticeCopy = {
    en: { timeout: 'No answer in time', connection: 'Could not connect', tls: 'The secure connection failed', dns: 'The address could not be resolved',
        dnsMismatch: 'The DNS answer differs from the expected one', port: 'The HTTP port is blocked', renewal: 'Certificate renewal failed',
        before: 'The certificate becomes valid on {date}', expired: 'The certificate expired on {date}', expires: 'The certificate expires on {date}' },
    ca: { timeout: 'No hi ha hagut resposta a temps', connection: 'No s’ha pogut connectar', tls: 'La connexió segura ha fallat', dns: 'No s’ha pogut resoldre l’adreça',
        dnsMismatch: 'La resposta DNS no coincideix amb l’esperada', port: 'El port HTTP està bloquejat', renewal: 'La renovació del certificat ha fallat',
        before: 'El certificat és vàlid a partir del {date}', expired: 'El certificat va caducar el {date}', expires: 'El certificat caduca el {date}' },
    de: { timeout: 'Keine rechtzeitige Antwort', connection: 'Verbindung fehlgeschlagen', tls: 'Die sichere Verbindung ist fehlgeschlagen', dns: 'Die Adresse konnte nicht aufgelöst werden',
        dnsMismatch: 'Die DNS-Antwort weicht von der erwarteten ab', port: 'Der HTTP-Port ist blockiert', renewal: 'Die Zertifikatserneuerung ist fehlgeschlagen',
        before: 'Das Zertifikat ist ab {date} gültig', expired: 'Das Zertifikat ist am {date} abgelaufen', expires: 'Das Zertifikat läuft am {date} ab' },
    es: { timeout: 'No hubo respuesta a tiempo', connection: 'No se pudo conectar', tls: 'Falló la conexión segura', dns: 'No se pudo resolver la dirección',
        dnsMismatch: 'La respuesta DNS no coincide con la esperada', port: 'El puerto HTTP está bloqueado', renewal: 'Falló la renovación del certificado',
        before: 'El certificado es válido a partir del {date}', expired: 'El certificado caducó el {date}', expires: 'El certificado caduca el {date}' },
    fr: { timeout: 'Aucune réponse dans le délai imparti', connection: 'Impossible de se connecter', tls: 'La connexion sécurisée a échoué', dns: 'Impossible de résoudre l’adresse',
        dnsMismatch: 'La réponse DNS diffère de celle attendue', port: 'Le port HTTP est bloqué', renewal: 'Le renouvellement du certificat a échoué',
        before: 'Le certificat est valide à partir du {date}', expired: 'Le certificat a expiré le {date}', expires: 'Le certificat expire le {date}' },
    it: { timeout: 'Nessuna risposta in tempo', connection: 'Impossibile connettersi', tls: 'La connessione sicura non è riuscita', dns: 'Impossibile risolvere l’indirizzo',
        dnsMismatch: 'La risposta DNS non corrisponde a quella attesa', port: 'La porta HTTP è bloccata', renewal: 'Il rinnovo del certificato non è riuscito',
        before: 'Il certificato è valido dal {date}', expired: 'Il certificato è scaduto il {date}', expires: 'Il certificato scade il {date}' },
    ja: { timeout: '時間内に応答がありませんでした', connection: '接続できませんでした', tls: '安全な接続に失敗しました', dns: 'アドレスを解決できませんでした',
        dnsMismatch: 'DNS の応答が期待値と異なります', port: 'HTTP ポートがブロックされています', renewal: '証明書の更新に失敗しました',
        before: '証明書は {date} から有効です', expired: '証明書は {date} に失効しました', expires: '証明書は {date} に失効します' },
    pl: { timeout: 'Brak odpowiedzi w wyznaczonym czasie', connection: 'Nie udało się połączyć', tls: 'Nie udało się nawiązać bezpiecznego połączenia', dns: 'Nie udało się rozpoznać adresu',
        dnsMismatch: 'Odpowiedź DNS różni się od oczekiwanej', port: 'Port HTTP jest zablokowany', renewal: 'Nie udało się odnowić certyfikatu',
        before: 'Certyfikat jest ważny od {date}', expired: 'Certyfikat wygasł {date}', expires: 'Certyfikat wygasa {date}' },
    pt: { timeout: 'Não houve resposta a tempo', connection: 'Não foi possível estabelecer a conexão', tls: 'A conexão segura falhou', dns: 'Não foi possível resolver o endereço',
        dnsMismatch: 'A resposta DNS difere da esperada', port: 'A porta HTTP está bloqueada', renewal: 'A renovação do certificado falhou',
        before: 'O certificado é válido a partir de {date}', expired: 'O certificado expirou em {date}', expires: 'O certificado expira em {date}' },
    ru: { timeout: 'Ответ не пришёл вовремя', connection: 'Не удалось подключиться', tls: 'Не удалось установить защищённое соединение', dns: 'Не удалось разрешить адрес',
        dnsMismatch: 'Ответ DNS отличается от ожидаемого', port: 'Порт HTTP заблокирован', renewal: 'Не удалось обновить сертификат',
        before: 'Сертификат действует с {date}', expired: 'Срок действия сертификата истёк {date}', expires: 'Срок действия сертификата истекает {date}' },
    'zh-Hans': { timeout: '未在规定时间内收到响应', connection: '无法连接', tls: '安全连接失败', dns: '无法解析地址',
        dnsMismatch: 'DNS 响应与预期不符', port: 'HTTP 端口被阻止', renewal: '证书续期失败',
        before: '证书自 {date} 起生效', expired: '证书已于 {date} 过期', expires: '证书将于 {date} 过期' },
} satisfies Record<keyof typeof HEALTH_CHECK_FAILURE_COPY, Record<(typeof endpointCopy)[keyof typeof endpointCopy] | 'before' | 'expired' | 'expires', string>>;

const endpointCopy = {
    timeout: 'timeout', connection: 'connection', connection_failed: 'connection', connection_reset: 'connection',
    tls: 'tls', dns: 'dns', dns_missing: 'dns', dns_mismatch: 'dnsMismatch', http_port_blocked: 'port',
    certificate_renewal_failed: 'renewal',
} as const satisfies Record<Extract<HealthCheckFailureFactV1, { kind: 'endpoint' }>['reason'], string>;

export function formatHealthCheckFailureSentence(
    fact: HealthCheckFailureFactV1 | undefined,
    observedAt: number,
    language: keyof typeof HEALTH_CHECK_FAILURE_COPY = 'en',
): string | undefined {
    if (!fact) return;
    const shared = HEALTH_CHECK_FAILURE_COPY[language];
    const copy = noticeCopy[language];
    const end = language === 'ja' || language === 'zh-Hans' ? '。' : '.';
    switch (fact.kind) {
        case 'http':
            return shared.causeAnswered({ status: String(fact.httpStatus), expected: String(fact.expectStatus) }) + end;
        case 'keyword':
            return shared.causeKeywordMissing + end;
        case 'endpoint':
            return copy[endpointCopy[fact.reason]] + end;
        case 'certificate': {
            const startsLater = fact.notBefore !== undefined && observedAt < fact.notBefore ? fact.notBefore : undefined;
            const date = new Date(startsLater ?? fact.notAfter);
            if (Number.isNaN(date.getTime())) return;
            const text = startsLater !== undefined ? copy.before : observedAt >= fact.notAfter ? copy.expired : copy.expires;
            return text.replace('{date}', date.toISOString().split('T')[0]) + end;
        }
    }
}
