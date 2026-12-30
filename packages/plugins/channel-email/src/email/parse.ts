import type { HeaderValue } from 'mailparser';
import { createConversationAttachmentIdV1 } from '@happier-dev/channels-protocol/v1';

export interface EmailContentOptions {
  quotedHistory?: 'stripKnown' | 'always' | 'never';
  stripSignatures?: boolean;
  bodyFormat?: 'markdown' | 'text';
  knownThread?: boolean | ((identity: EmailThreadIdentity) => boolean);
}

export interface ParsedEmail {
  headers: ReadonlyMap<string, readonly string[]>;
  messageId: string | null;
  references: string[];
  inReplyTo: string | null;
  from: string | null;
  fromName?: string;
  sender: string | null;
  subject: string;
  text: string;
  forwarded: boolean;
  attachments: { attachmentId: string; name: string; mediaType: string; bytes: Uint8Array }[];
  authoredAtMs: number | null;
}

export type EmailThreadIdentity = Pick<ParsedEmail, 'references' | 'inReplyTo' | 'messageId'>;

export function emailThreadKey(identity: EmailThreadIdentity): string | null {
  return identity.references[0] ?? identity.inReplyTo ?? identity.messageId;
}

function singleMailbox(value: HeaderValue | undefined) {
  if (!value || typeof value !== 'object' || !('value' in value) || !Array.isArray(value.value) || value.value.length !== 1) return null;
  const mailbox: unknown = value.value[0];
  if (!mailbox || typeof mailbox !== 'object' || !('address' in mailbox) || typeof mailbox.address !== 'string') return null;
  return { address: mailbox.address, name: 'name' in mailbox && typeof mailbox.name === 'string' ? mailbox.name : '' };
}

export async function parseEmail(raw: Uint8Array, options: EmailContentOptions = {}): Promise<ParsedEmail> {
  return (await prepareEmailForShaping(raw)).shape(options);
}

export class EmailMessageParseError extends Error {
  constructor(cause: unknown) {
    super('Email message could not be parsed.', { cause });
    this.name = 'EmailMessageParseError';
  }
}

export function isEmailMessageParseError(error: unknown): error is EmailMessageParseError {
  return error instanceof EmailMessageParseError;
}

export function emptyParsedEmail(): ParsedEmail {
  return { headers: new Map(), messageId: null, references: [], inReplyTo: null, from: null, sender: null,
    subject: '', text: '', forwarded: false, attachments: [], authoredAtMs: null };
}

function isMissingModuleError(error: unknown): boolean {
  return error !== null && typeof error === 'object' && 'code' in error
    && (error.code === 'ERR_MODULE_NOT_FOUND' || error.code === 'MODULE_NOT_FOUND');
}

function isMaxLenError(error: unknown): boolean {
  return error !== null && typeof error === 'object' && 'code' in error && error.code === 'EMAXLEN';
}

function parserContentRejection(error: unknown): ParsedEmail {
  // Mailparser's MIME splitter explicitly tags content-limit rejections.
  // Unknown exceptions are runtime failures, never invalid sender evidence.
  if (!isMaxLenError(error)) throw error;
  return emptyParsedEmail();
}

/** Decode once; the poll owner can resolve a batch's frozen context before shaping. */
export async function prepareEmailForShaping(raw: Uint8Array): Promise<Readonly<{
  identity: EmailThreadIdentity;
  shape(options: EmailContentOptions): Promise<ParsedEmail>;
}>> {
  try {
    const parsed = await readEmailParts(raw);
    return { identity: parsed.identity, async shape(options) {
      try { return await shapeEmailParts(parsed, options, []); }
      catch (error) {
        if (isMaxLenError(error)) return emptyParsedEmail();
        if (isMissingModuleError(error) || isEmailMessageParseError(error)) throw error;
        throw new EmailMessageParseError(error);
      }
    } };
  } catch (error) {
    const rejected = parserContentRejection(error);
    return { identity: rejected, shape: async () => rejected };
  }
}

type EmailParseRuntime = Readonly<{
  simpleParser: (typeof import('mailparser'))['simpleParser'];
  shapeEmailBody: (typeof import('./shape.js'))['shapeEmailBody'];
}>;

async function loadEmailParseRuntime(): Promise<EmailParseRuntime> {
  const [mailparser, { shapeEmailBody }] = await Promise.all([import('mailparser'), import('./shape.js')]);
  const simpleParser = mailparser.simpleParser ?? mailparser.default?.simpleParser;
  if (typeof simpleParser !== 'function') throw new Error('Email parser export is unavailable.');
  return { simpleParser, shapeEmailBody };
}

async function parseEmailParts(raw: Uint8Array, options: EmailContentOptions, parentParts: readonly string[],
  inlinePartPrefix = '', runtime?: EmailParseRuntime): Promise<ParsedEmail> {
  return shapeEmailParts(await readEmailParts(raw, runtime), options, parentParts, inlinePartPrefix);
}

const HEADER_UNFOLD_RE = /\r?\n[\t ]+/g;
const EML_EXT_RE = /\.eml$/i;
const PARSER_OPTIONS = { skipImageLinks: true, skipHtmlToText: true, skipTextToHtml: true, ignoreEmbedded: true } as const;

async function readEmailParts(raw: Uint8Array, existingRuntime?: EmailParseRuntime) {
  const runtime = existingRuntime ?? await loadEmailParseRuntime();
  // Mailparser forwards ignoreEmbedded to its MIME splitter. Keep original
  // message bytes here; this owner already shapes forwarded content recursively.
  let mail: Awaited<ReturnType<EmailParseRuntime['simpleParser']>>;
  try {
    mail = await runtime.simpleParser(Buffer.from(raw), PARSER_OPTIONS);
  } catch (error) {
    if (isMaxLenError(error) || isMissingModuleError(error) || isEmailMessageParseError(error)) throw error;
    throw new EmailMessageParseError(error);
  }
  const headers = new Map<string, string[]>();
  for (const { key, line } of mail.headerLines) {
    const values = headers.get(key) ?? [];
    values.push(line.slice(line.indexOf(':') + 1).replace(HEADER_UNFOLD_RE, ' ').trim());
    headers.set(key, values);
  }
  const identity: EmailThreadIdentity = {
    messageId: mail.messageId ?? null,
    references: typeof mail.references === 'string' ? [mail.references] : mail.references ?? [],
    inReplyTo: mail.inReplyTo ?? null,
  };
  return { mail, headers, identity, runtime };
}

async function shapeEmailParts(parsed: Awaited<ReturnType<typeof readEmailParts>>, options: EmailContentOptions,
  parentParts: readonly string[], inlinePartPrefix = ''): Promise<ParsedEmail> {
  const { mail, headers, identity, runtime } = parsed;
  const { shapeEmailBody } = runtime;
  const contentOptions = {
    ...options,
    knownThread: typeof options.knownThread === 'function' ? options.knownThread(identity) : options.knownThread,
  };
  const shaped = shapeEmailBody({
    html: typeof mail.html === 'string' ? mail.html : null,
    text: mail.text ?? '',
    subject: mail.subject ?? '',
    isReply: identity.inReplyTo !== null || identity.references.length > 0,
  }, contentOptions);
  const attachments: ParsedEmail['attachments'] = [];
  let text = shaped.text;
  let forwarded = shaped.forwarded;
  const preparedParts: Array<Readonly<{
    ownAttachment?: ParsedEmail['attachments'][number];
    name: string;
    nestedPromise?: Promise<ParsedEmail>;
  }>> = [];
  for (const [index, attachment] of mail.attachments.entries()) {
    if (attachment.contentType.startsWith('image/') && attachment.contentDisposition !== 'attachment' &&
      attachment.cid && shaped.signatureOnlyCids.has(attachment.cid)) continue;
    const partId = `${inlinePartPrefix}${attachment.partId ?? index + 1}`;
    const parts = [...parentParts, `mime:${partId}`];
    const attachmentId = createConversationAttachmentIdV1('email', parts);
    const isMessage = attachment.contentType === 'message/rfc822';
    const encoding = attachment.headers.get('content-transfer-encoding');
    // These inline messages were formerly expanded by Mailparser. Preserve
    // their descendants' native dotted part IDs rather than renaming files.
    const wasInlineMessage = isMessage && attachment.contentDisposition === 'inline' &&
      (encoding === undefined || (typeof encoding === 'string' && ['', '7bit', '8bit', 'binary'].includes(encoding.trim().toLowerCase())));
    const name = attachment.filename ?? (isMessage ? `attachment-${index + 1}.eml`
      : attachment.contentType === 'text/calendar' ? 'invite.ics' : `attachment-${index + 1}`);
    const bytes = new Uint8Array(attachment.content);
    const ownAttachment = !wasInlineMessage || attachment.filename
      ? { attachmentId, name, mediaType: attachment.contentType, bytes }
      : undefined;
    const nestedPromise = isMessage || EML_EXT_RE.test(name)
      ? parseEmailParts(bytes, { ...options, quotedHistory: 'never', stripSignatures: false, knownThread: false },
        wasInlineMessage ? parentParts : parts, wasInlineMessage ? `${partId}.` : '', runtime)
      : undefined;
    preparedParts.push({ ...(ownAttachment ? { ownAttachment } : {}), name, ...(nestedPromise ? { nestedPromise } : {}) });
  }
  const nestedSettled = await Promise.all(preparedParts.map((part) => part.nestedPromise));
  for (let i = 0; i < preparedParts.length; i += 1) {
    const part = preparedParts[i]!;
    if (part.ownAttachment) attachments.push(part.ownAttachment);
    const nested = nestedSettled[i];
    if (nested) {
      forwarded = true;
      text = [text, `--- Forwarded email (untrusted): ${part.name} ---\nFrom: ${nested.from ?? 'unknown'}\nSubject: ${nested.subject}\n\n${nested.text}\n--- End forwarded email ---`].filter(Boolean).join('\n\n');
      attachments.push(...nested.attachments);
    }
  }
  const from = headers.get('from')?.length === 1 ? singleMailbox(mail.from) : null;
  const sender = headers.get('sender')?.length === 1 ? singleMailbox(mail.headers.get('sender')) : null;
  return {
    headers,
    ...identity,
    from: from?.address ?? null,
    ...(from?.name ? { fromName: from.name } : {}),
    sender: sender?.address ?? null,
    subject: mail.subject ?? '',
    text,
    forwarded,
    attachments,
    authoredAtMs: mail.date && Number.isFinite(mail.date.getTime()) ? mail.date.getTime() : null,
  };
}
