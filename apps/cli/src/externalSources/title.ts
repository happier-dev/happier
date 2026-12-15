/** Keep explicit, single-line display metadata separate from conversation bodies. */
export function sanitizeTitle(input: unknown): string | undefined {
 if(typeof input!=='string'||/[\p{Cc}\u2028\u2029]/u.test(input))return undefined;
 const title=input.trim();
 return title&&Array.from(title).length<=160?title:undefined;
}
