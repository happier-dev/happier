import { createHash } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { normalizeAlphaEmail } from '../worker/email/contacts.ts';
import { importHmacKey, utf8 } from '../worker/email/encoding.ts';
import { CONTACT_ID_PATTERN, makeListLink, UNSUBSCRIBE_PATH } from '../worker/email/links.ts';
import { renderEmail } from '../worker/email/layout.ts';
import { getSesSendRate, sendListEmail } from '../worker/email/ses.ts';
import { alphaOrigin, executeAlphaD1 } from './alpha-wrangler.mjs';

export async function sendBroadcast(contacts, receipt, rate, send, clock = { now: () => performance.now(), wait: sleep }) {
    const previous = await readFile(receipt, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
    });
    const sent = new Set(previous.split(/\r?\n/));
    let nextSendAt = clock.now();
    let count = 0;
    for (const contact of contacts) {
        if (sent.has(contact.id)) continue;
        const remaining = nextSendAt - clock.now();
        if (remaining > 0) await clock.wait(Math.ceil(remaining));
        await send(contact);
        nextSendAt = clock.now() + 1000 / rate;
        await appendFile(receipt, `${contact.id}\n`, { mode: 0o600, flush: true });
        sent.add(contact.id);
        count++;
    }
    return count;
}

// The authored file is the body only; the shared layout adds the header, typography, dark mode and footer.
export function renderBroadcast({ origin, subject, preheader, html, text, unsubscribe }) {
    const body = (/<body\b[^>]*>([\s\S]*)<\/body\s*>/i.exec(html)?.[1] ?? html).replace(/<!--[\s\S]*?-->/g, '');
    return renderEmail({ origin, subject, preheader, html: body, text, unsubscribeUrl: unsubscribe });
}

async function main() {
    const { values } = parseArgs({
        options: {
            env: { type: 'string' }, subject: { type: 'string' }, preheader: { type: 'string' },
            html: { type: 'string' }, text: { type: 'string' }, send: { type: 'boolean' },
        },
    });
    const origin = alphaOrigin(values.env);
    const subject = values.subject?.trim();
    if (!subject || /[\r\n]/.test(subject) || !values.html) {
        throw new Error('Usage: alpha-broadcast.mjs --env next|production --subject TEXT --html FILE [--text FILE] [--preheader TEXT] [--send]');
    }
    const html = await readFile(values.html, 'utf8');
    const text = values.text === undefined ? undefined : await readFile(values.text, 'utf8');
    // The inbox preview line: the flag, else the plain text's first paragraph.
    const preheader = values.preheader?.trim() || text?.trim().split(/\r?\n\s*\r?\n/, 1)[0].replace(/\s+/g, ' ') || '';
    const render = unsubscribe => renderBroadcast({ origin, subject, preheader, html, text, unsubscribe });
    const contacts = executeAlphaD1(values.env, [
        '--command', "SELECT id, email FROM alpha_contacts WHERE status = 'confirmed' ORDER BY id",
    ]);
    if (!contacts.every(contact => typeof contact.id === 'string' && CONTACT_ID_PATTERN.test(contact.id) &&
        typeof contact.email === 'string' && normalizeAlphaEmail(contact.email) === contact.email)) {
        throw new Error('D1 returned a malformed confirmed contact');
    }
    console.log(`${contacts.length} confirmed contacts`);

    if (!values.send) {
        const sample = render(`${origin}${UNSUBSCRIBE_PATH}?t=preview`);
        console.log(`Subject: ${subject}\nPreview: ${preheader}\n\n${sample.html}`);
        if (sample.text !== undefined) console.log(sample.text);
        else console.warn('No --text file: the email will have no plain-text part.');
        return;
    }
    if (!contacts.length) return;

    const {
        SES_REGION: region, ALPHA_FROM: from, AWS_SES_ACCESS_KEY_ID: accessKey,
        AWS_SES_SECRET_ACCESS_KEY: secretKey, ALPHA_LIST_SIGNING_KEY: secret,
    } = process.env;
    if (!region || !from || !accessKey || !secretKey || !secret) {
        throw new Error('Set SES_REGION, ALPHA_FROM, AWS_SES_ACCESS_KEY_ID, AWS_SES_SECRET_ACCESS_KEY and ALPHA_LIST_SIGNING_KEY');
    }
    const config = { region, accessKey, secretKey };
    const rate = await getSesSendRate(config);
    const key = await importHmacKey(utf8.encode(secret));
    const campaign = createHash('sha256').update(JSON.stringify([values.env, subject, html, text])).digest('hex');
    const receipt = join(process.cwd(), `.alpha-broadcast-${campaign}.log`);
    console.log(`Resume file: ${receipt}`);
    const count = await sendBroadcast(contacts, receipt, rate, async contact => {
        const unsubscribe = await makeListLink(origin, key, contact.id, 'unsubscribe');
        const response = await sendListEmail(config, {
            from, to: contact.email, subject, unsubscribe, ...render(unsubscribe),
        });
        if (!response.ok) throw new Error(`SES SendEmail failed (HTTP ${response.status}); rerun to resume`);
    });
    console.log(`${count} sent in this run`);
}

if (import.meta.main) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
