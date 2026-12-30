/** The files a package loads by address, named in the JSON beside the import and served with the page. */
declare module '*?hosted-package' {
    const directory: string;
    export default directory;
    export function importModule(file: string): Promise<unknown>;
}
