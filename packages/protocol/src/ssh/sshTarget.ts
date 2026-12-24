export type ParsedSshTarget = Readonly<{
  username: string;
  host: string;
}>;

export function parseSshTarget(value: string): ParsedSshTarget {
  const text = String(value ?? '').trim();
  if (!text) {
    return {
      username: '',
      host: '',
    };
  }

  const atIndex = text.lastIndexOf('@');
  if (atIndex > 0) {
    return {
      username: text.slice(0, atIndex).trim(),
      host: text.slice(atIndex + 1).trim(),
    };
  }

  return {
    username: '',
    host: text,
  };
}

/** `server:2222` or `[2001:db8::7]:2222`, as people write an address, split into what SSH takes apart. */
export function splitSshHostPort(value: string): Readonly<{ host: string; port: string }> {
  const host = value.trim();
  const written = /^(?:\[([^\]]+)\]|([^:\[\]]+)):(\d{1,5})$/u.exec(host);
  return written ? { host: written[1] ?? written[2]!, port: written[3]! } : { host, port: '' };
}

export function buildSshTarget(params: Readonly<{
  username: string;
  host: string;
}>): string {
  const username = String(params.username ?? '').trim();
  const host = String(params.host ?? '').trim();
  if (!host) {
    return '';
  }
  return username ? `${username}@${host}` : host;
}
