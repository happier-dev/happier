import axios from 'axios';
import { sanitizeDoctorDiagnosticText } from '@happier-dev/protocol/diagnostics/doctorSnapshot';

function redactUrlForLog(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim();
  if (!value) return undefined;
  const redactTelegramBotTokenPath = (input: string): string => input.replace(
    /\/bot[^/?#]+(?=\/|$)/u,
    '/<redacted>',
  );
  const redactUrlUserInfo = (input: string): string => input
    .replace(/^([a-z][a-z\d+.-]*:\/\/)([^/?#@]+@)+/iu, '$1')
    .replace(/^(\/\/)([^/?#@]+@)+/u, '$1')
    .replace(/^([^/?#:@\s]+:)([^/?#@]+@)+/u, '')
    .replace(
      /^([^/?#:@\s]+@)+(?=(?:localhost|\[[^\]]+\]|[^/?#@]+\.[^/?#@]+|[^/?#@]+:\d+)(?:[/?#]|$))/iu,
      '',
    );
  try {
    const parsed = new URL(value);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return redactTelegramBotTokenPath(redactUrlUserInfo(parsed.toString()));
  } catch {
    if (value.startsWith('//')) {
      try {
        const parsed = new URL(`https:${value}`);
        parsed.username = '';
        parsed.password = '';
        parsed.search = '';
        parsed.hash = '';
        return `//${parsed.host}${redactTelegramBotTokenPath(parsed.pathname)}`;
      } catch {
        // Fall through to the generic best-effort path below.
      }
    }
    // Best-effort: strip query/hash to avoid leaking secrets in URLs.
    return redactTelegramBotTokenPath(redactUrlUserInfo(value.split('?')[0]?.split('#')[0] ?? value));
  }
}

const LOG_URL_TOKEN_PATTERN = /\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>]+|(?<!:)\/\/[^\s"'<>]+|\b[^/?#:@\s]+(?::[^/?#@\s]+)?@(?:localhost|\[[^\]\s]+\]|[^/?#@\s]+\.[^/?#@\s]+|[^/?#@\s]+:\d+)[^\s"'<>]*/giu;

function redactMessageForLog(raw: unknown): string {
  return sanitizeDoctorDiagnosticText(String(raw))
    .replace(LOG_URL_TOKEN_PATTERN, (match) => redactUrlForLog(match) ?? '<redacted>');
}

function readSafeResponseField(data: unknown, field: 'error' | 'reason'): string | undefined {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const raw = (data as Record<string, unknown>)[field];
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim();
  return /^[A-Za-z0-9_.:-]{1,160}$/u.test(value) ? value : undefined;
}

export function readAxiosResponseErrorCodeForLog(error: unknown): string | undefined {
  return axios.isAxiosError(error) ? readSafeResponseField(error.response?.data, 'error') : undefined;
}

// IMPORTANT: Do not log axios error.config.headers.Authorization or request body, which may contain secrets.
export function serializeAxiosErrorForLog(error: unknown): Record<string, unknown> {
  if (axios.isAxiosError(error)) {
    const responseError = readAxiosResponseErrorCodeForLog(error);
    const responseReason = readSafeResponseField(error.response?.data, 'reason');
    return {
      name: error.name,
      message: redactMessageForLog(error.message),
      code: typeof error.code === 'string' ? redactMessageForLog(error.code) : error.code,
      status: error.response?.status,
      method: typeof error.config?.method === 'string' ? error.config.method.toUpperCase() : undefined,
      url: redactUrlForLog(error.config?.url),
      ...(responseError ? { responseError } : {}),
      ...(responseReason ? { responseReason } : {}),
    };
  }

  if (error instanceof Error) {
    const code: unknown = 'code' in error ? error.code : undefined;
    return {
      name: error.name,
      message: redactMessageForLog(error.message),
      ...(typeof error.stack === 'string' ? { stack: redactMessageForLog(error.stack) } : {}),
      ...(typeof code === 'string' ? { code: redactMessageForLog(code) } : typeof code === 'number' ? { code } : {}),
    };
  }

  return { message: redactMessageForLog(error) };
}
