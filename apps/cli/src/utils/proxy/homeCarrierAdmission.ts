import { randomBytes, timingSafeEqual } from 'node:crypto';

/** Marks a request to this process's own Home carrier listener. The listener removes it before forwarding. */
export const HOME_CARRIER_ADMISSION_HEADER = 'x-happier-home-carrier-admission';

const admissions = new Map<string, string>();

/**
 * A loopback listener is reachable by everyone on the computer. This process keeps one
 * secret per listener, and the three owners of Home requests (Axios, fetch and sockets) attach it.
 */
export function openHomeCarrierAdmission(origin: string) {
  const secret = randomBytes(32).toString('base64url');
  const expected = Buffer.from(secret);
  admissions.set(origin, secret);
  return {
    admits(presented: string | string[] | undefined): boolean {
      if (typeof presented !== 'string') return false;
      const bytes = Buffer.from(presented);
      return bytes.length === expected.length && timingSafeEqual(bytes, expected);
    },
    close() {
      if (admissions.get(origin) === secret) admissions.delete(origin);
    },
  };
}

export function isRegisteredHomeCarrierOrigin(origin: string): boolean {
  return admissions.has(origin);
}

export function readHomeCarrierAdmissionHeaders(url: string): Readonly<Record<string, string>> | undefined {
  if (admissions.size === 0 || !URL.canParse(url)) return undefined;
  const secret = admissions.get(new URL(url).origin);
  return secret === undefined ? undefined : { [HOME_CARRIER_ADMISSION_HEADER]: secret };
}
