import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isAxiosError } from 'axios';

import { ConfiguredHomeGatewayRefusal, HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';
import { InvalidHomeProxyConfigurationError } from './invalidHomeProxyConfigurationError';

/** Marks a request to this process's own Home carrier listener. The listener removes it before forwarding. */
export const HOME_CARRIER_ADMISSION_HEADER = 'x-happier-home-carrier-admission';

type ReportFailure = (failure: Error) => void;
type Admission = Readonly<{
  secret: string;
  readUpstream: () => string;
  pending: Map<string, ReportFailure>;
}>;

const admissions = new Map<string, Admission>();

/**
 * A loopback listener is reachable by everyone on the computer. This process keeps one
 * secret per listener, and the three owners of Home requests (Axios, fetch and sockets) attach it.
 */
export function openHomeCarrierAdmission(origin: string, readUpstream: () => string) {
  const secret = randomBytes(32).toString('base64url');
  const expected = Buffer.from(secret);
  const admission: Admission = { secret, readUpstream, pending: new Map() };
  admissions.set(origin, admission);
  return {
    admit(presented: string | string[] | undefined): { reportFailure?: ReportFailure } | undefined {
      if (typeof presented !== 'string') return undefined;
      const separator = presented.indexOf('.');
      const bytes = Buffer.from(separator === -1 ? presented : presented.slice(0, separator));
      if (bytes.length !== expected.length || !timingSafeEqual(bytes, expected)) return undefined;
      if (separator === -1) return {};
      const reportFailure = admission.pending.get(presented);
      return reportFailure ? { reportFailure } : undefined;
    },
    close() {
      if (admissions.get(origin) === admission) admissions.delete(origin);
    },
  };
}

export function isRegisteredHomeCarrierOrigin(origin: string): boolean {
  return admissions.has(origin);
}

function readAdmission(url: string): Admission | undefined {
  if (admissions.size === 0 || !URL.canParse(url)) return undefined;
  return admissions.get(new URL(url).origin);
}

export function readVerifiedHomeCarrierUpstream(url: string): string | undefined {
  return readAdmission(url)?.readUpstream();
}

export function readHomeCarrierAdmissionHeaders(url: string): Readonly<Record<string, string>> | undefined {
  const admission = readAdmission(url);
  return admission && { [HOME_CARRIER_ADMISSION_HEADER]: admission.secret };
}

/** Associates an original failure with this HTTP exchange, including when a pooled socket serves several exchanges. */
export async function sendAdmittedHomeCarrierRequest<T>(
  url: string,
  send: (admission?: Readonly<Record<string, string>>) => Promise<T>,
): Promise<T> {
  const admission = readAdmission(url);
  if (!admission) return send();
  const ticket = `${admission.secret}.${randomBytes(16).toString('base64url')}`;
  let failure: Error | undefined;
  admission.pending.set(ticket, error => { failure = error; });
  try {
    return await send({ [HOME_CARRIER_ADMISSION_HEADER]: ticket });
  } catch (error) {
    if (!failure) throw error;
    if (!isAxiosError(error) || failure instanceof HomeClientCertificateUnavailableError
      || failure instanceof ConfiguredHomeGatewayRefusal || failure instanceof InvalidHomeProxyConfigurationError) throw failure;
    const code = 'code' in failure && typeof failure.code === 'string' ? failure.code : undefined;
    // Keep the adapter's no-response error for retry, with the upstream code for dispatch classification.
    if (code !== undefined) error.code = code;
    error.cause = failure;
    throw error;
  } finally {
    admission.pending.delete(ticket);
  }
}
