/** IP address literals, checked the same way in the App, on phones and on the server. */

/** Strict IPv4 grammar (mirrors the Rust std parser: 0-255 octets, no leading zeros). */
export function isValidIpv4Address(value: string): boolean {
  const octets = value.split('.');
  if (octets.length !== 4) return false;
  return octets.every((octet) => {
    if (!/^[0-9]{1,3}$/u.test(octet)) return false;
    if (octet.length > 1 && octet.startsWith('0')) return false;
    return Number(octet) <= 255;
  });
}

/** Groups of 1-4 hex digits; returns the group count, or null when malformed. */
function parseIpv6Groups(section: string): number | null {
  if (section === '') return 0;
  const groups = section.split(':');
  for (const group of groups) {
    if (!/^[0-9A-Fa-f]{1,4}$/u.test(group)) return null;
  }
  return groups.length;
}

/** Lexical IPv6 grammar: one optional `::` compression, optional embedded IPv4 tail. */
export function isValidIpv6Address(value: string): boolean {
  if (!value) return false;
  let body = value;
  let tailGroups = 0;
  const lastColonIndex = value.lastIndexOf(':');
  const possibleTail = lastColonIndex >= 0 ? value.slice(lastColonIndex + 1) : value;
  if (possibleTail.includes('.')) {
    // Embedded IPv4 tail (`::ffff:192.0.2.1`) encodes the final two groups.
    if (lastColonIndex < 0 || !isValidIpv4Address(possibleTail)) return false;
    tailGroups = 2;
    const tailFollowsCompression = value[lastColonIndex - 1] === ':';
    body = value.slice(0, tailFollowsCompression ? lastColonIndex + 1 : lastColonIndex);
  }
  const sections = body.split('::');
  if (sections.length > 2) return false;
  if (sections.length === 1) {
    const groups = parseIpv6Groups(sections[0] ?? '');
    return groups !== null && groups + tailGroups === 8;
  }
  const left = parseIpv6Groups(sections[0] ?? '');
  const right = parseIpv6Groups(sections[1] ?? '');
  if (left === null || right === null) return false;
  // `::` must stand for at least one group.
  return left + right + tailGroups <= 7;
}
