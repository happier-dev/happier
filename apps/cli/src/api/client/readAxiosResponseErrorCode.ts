import axios from 'axios';
import { SessionInputAdmissionRejectionCodeV1Schema, type SessionInputAdmissionRejectionCodeV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';

export function readAxiosResponseErrorCode(error: unknown): string | null {
  if (!axios.isAxiosError(error)) return null;
  const data: unknown = error.response?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const code = (data as Record<string, unknown>).error;
  return typeof code === 'string' && code.trim().length > 0 ? code.trim() : null;
}

/** Home's typed Session input refusal (`{ error: 'invalid-params', code }`), else null. */
export function readHttpAdmissionRejectionCode(error: unknown): SessionInputAdmissionRejectionCodeV1 | null {
  if (!error || typeof error !== 'object') return null;
  const response = (error as { response?: unknown }).response;
  if (!response || typeof response !== 'object') return null;
  const data = (response as { data?: unknown }).data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const parsed = SessionInputAdmissionRejectionCodeV1Schema.safeParse(
    (data as Record<string, unknown>).code,
  );
  return parsed.success ? parsed.data : null;
}
