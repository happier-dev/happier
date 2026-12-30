/** getfacl ships in the `acl` package, which stock cloud images may omit. */
export const MISSING_ACL_REMEDY = 'Install the acl package on this Machine, then try again.';

/** getfacl access entries; default ACLs describe future children, not current access. */
export function parsePosixAcl(text: string): string[] {
    return text.split('\n').map(line => line.split('#')[0]!.trim()).filter(Boolean).sort();
}

/**
 * The mask that also admits 'x', or the entry (not `own`) which that would let in although the present mask shuts it out.
 * Without a mask the group's own rights are the limit, as chmod shows them.
 */
export function posixAclMaskAdmittingTraversal(lines: readonly string[], own: string): { mask: string } | { shutOut: string } {
    const current = (lines.find(line => line.startsWith('mask::')) ?? lines.find(line => line.startsWith('group::')))?.split(':').at(-1) ?? '---';
    const shutOut = current.endsWith('x') || !lines.some(line => line.startsWith('mask::')) ? undefined
        : lines.find(line => /^(?:user:[^:]+|group:[^:]*):[r-][w-]x$/.test(line) && !line.startsWith(own));
    return shutOut ? { shutOut } : { mask: `${current.slice(0, 2)}x` };
}

/** Named users and every group entry are constrained by the access mask. */
export function posixAclEntryAllows(lines: readonly string[], entry: string, permission: 'r' | 'w' | 'x'): boolean {
    const value = lines.find(line => line.startsWith(entry))?.slice(entry.length);
    if (!value || !/^[r-][w-][x-]$/.test(value) || !value.includes(permission)) return false;
    const mask = lines.find(line => line.startsWith('mask::'))?.slice('mask::'.length);
    return mask === undefined || /^[r-][w-][x-]$/.test(mask) && mask.includes(permission);
}
