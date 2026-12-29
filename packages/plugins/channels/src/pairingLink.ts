import { MAX_CONVERSATION_PAIRING_DEEP_LINK_TEMPLATE_UTF8_BYTES, normalizeConversationPairingToken } from '@happier-dev/channels-protocol/v1';

const PAIRING_TOKEN_MARKER = '{{token}}';
const UTF8_ENCODER = new TextEncoder();

function isPairingTemplate(value: string): boolean {
  if (UTF8_ENCODER.encode(value).byteLength > MAX_CONVERSATION_PAIRING_DEEP_LINK_TEMPLATE_UTF8_BYTES) {
    return false;
  }
  return value.split(PAIRING_TOKEN_MARKER).length - 1 === 1;
}

export function renderConversationPairingDeepLink(input: Readonly<{
  template: string;
  normalizedToken: string;
}>): string | null {
  if (normalizeConversationPairingToken(input.normalizedToken) !== input.normalizedToken || !isPairingTemplate(input.template)) {
    return null;
  }

  const rendered = input.template.replace(PAIRING_TOKEN_MARKER, input.normalizedToken);
  try {
    const url = new URL(rendered);
    const encodedToken = `${url.pathname}${url.search}${url.hash}`;
    return url.protocol === 'https:' && encodedToken.includes(input.normalizedToken)
      ? rendered
      : null;
  } catch {
    return null;
  }
}

/** The same Telegram pairing token can start a private chat or be offered to a group. */
export function readTelegramPairingLink(value: string | null) {
  if (value === null) return null;
  try {
    const url = new URL(value);
    const botUsername = url.pathname.slice(1);
    const token = url.searchParams.get('start');
    if (url.origin !== 'https://t.me' || !/^[A-Za-z0-9_]{5,32}$/u.test(botUsername)
      || token === null || token !== normalizeConversationPairingToken(token)) return null;
    url.searchParams.delete('start');
    url.searchParams.set('startgroup', token);
    return { botUsername, groupLinkUrl: url.href, groupCommand: `/start@${botUsername} ${token}` };
  } catch {
    return null;
  }
}
