export type NativeMysqlFamily = 'mysql' | 'mariadb';

/** Only the Docker Official Images delivered by the managed service templates
 * provide the P42 in-container app/admin conventions used by this adapter.
 * The admitted container config digest and live server version are separate facts.
 */
export function isFirstPartyNativeMysqlImage(family: NativeMysqlFamily, reference?: string): boolean {
    if (!reference) return false;
    const image = reference.replace(/^(?:(?:docker\.io|index\.docker\.io|registry-1\.docker\.io)\/)?(?:library\/)?/u, '');
    const name = image.split(/[:@]/u, 1)[0];
    return name === family && !image.includes('/');
}
