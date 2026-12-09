import { base64, importHmacKey, utf8 } from './encoding.ts';

export type SesConfig = { region: string; accessKey: string; secretKey: string };

type ListEmail = {
    from: string;
    to: string;
    subject: string;
    html: string;
    text?: string;
    unsubscribe: string;
};

function hex(bytes: ArrayBuffer): string {
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function sha256(value: string): Promise<string> {
    return hex(await crypto.subtle.digest('SHA-256', utf8.encode(value)));
}

async function hmac(secret: BufferSource, message: string): Promise<ArrayBuffer> {
    return crypto.subtle.sign('HMAC', await importHmacKey(secret), utf8.encode(message));
}

async function sesRequest(config: SesConfig, method: 'GET' | 'POST', path: string, body?: string): Promise<Response> {
    const host = `email.${config.region}.amazonaws.com`;
    const timestamp = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
    const date = timestamp.slice(0, 8);
    const scope = `${date}/${config.region}/ses/aws4_request`;
    const headers = { 'content-type': 'application/json', host, 'x-amz-date': timestamp };
    const signedHeaders = Object.keys(headers).join(';');
    const canonicalHeaders = Object.entries(headers).map(([name, value]) => `${name}:${value}\n`).join('');
    const canonicalRequest = [method, path, '', canonicalHeaders, signedHeaders, await sha256(body ?? '')].join('\n');
    const toSign = ['AWS4-HMAC-SHA256', timestamp, scope, await sha256(canonicalRequest)].join('\n');
    let key = await hmac(utf8.encode(`AWS4${config.secretKey}`), date);
    for (const part of [config.region, 'ses', 'aws4_request']) key = await hmac(key, part);
    const signature = hex(await hmac(key, toSign));
    const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    try {
        return await fetch(`https://${host}${path}`, { method, headers: { ...headers, authorization }, body, redirect: 'manual' });
    } catch {
        // Fetch may include invalid header values in its error message.
        throw new TypeError('SES request could not be sent');
    }
}

function mimePart(kind: 'plain' | 'html', body: string): string {
    const data = base64(utf8.encode(body)).match(/.{1,76}/g)?.join('\r\n') ?? '';
    return `Content-Type: text/${kind}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${data}`;
}

export async function sendListEmail(config: SesConfig, message: ListEmail): Promise<Response> {
    const { from, to, subject, html, text, unsubscribe } = message;
    if ([from, to, subject, unsubscribe].some(value => /[\r\n]/.test(value))) {
        throw new Error('Invalid email header');
    }
    // RFC 2047 encoded words are limited to 75 characters. Split at code point
    // boundaries so long or non-ASCII subjects can fold without breaking UTF-8.
    const subjectWords: string[] = [];
    let chunk = '';
    for (const character of subject) {
        if (utf8.encode(chunk + character).length > 45) {
            subjectWords.push(`=?UTF-8?B?${base64(utf8.encode(chunk))}?=`);
            chunk = '';
        }
        chunk += character;
    }
    subjectWords.push(`=?UTF-8?B?${base64(utf8.encode(chunk))}?=`);

    const boundary = `alpha-${crypto.randomUUID()}`;
    const parts = text === undefined ? [mimePart('html', html)] : [mimePart('plain', text), mimePart('html', html)];
    const body = text === undefined ? parts[0] : [
        `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
        ...parts.flatMap(part => [`--${boundary}`, part]), `--${boundary}--`,
    ].join('\r\n');
    const raw = [
        `From: ${from}`, `To: ${to}`, `Subject: ${subjectWords.join('\r\n ')}`, 'MIME-Version: 1.0',
        `List-Unsubscribe: <${unsubscribe}>`, 'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
        body, '',
    ].join('\r\n');
    return sesRequest(config, 'POST', '/v2/email/outbound-emails', JSON.stringify({
        Destination: { ToAddresses: [to] },
        Content: { Raw: { Data: base64(utf8.encode(raw)) } },
    }));
}

export async function getSesSendRate(config: SesConfig): Promise<number> {
    const response = await sesRequest(config, 'GET', '/v2/email/account');
    if (!response.ok) throw new Error(`SES GetAccount failed (HTTP ${response.status})`);
    const account = await response.json() as { SendingEnabled?: boolean; SendQuota?: { MaxSendRate?: unknown } };
    const rate = account.SendQuota?.MaxSendRate;
    if (account.SendingEnabled !== true || typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
        throw new Error('SES sending is disabled or its max send rate is unavailable');
    }
    return rate;
}
