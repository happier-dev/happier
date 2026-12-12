declare module 'css-tree/parser' {
    const parse: (source: string, options?: Readonly<{ positions?: boolean }>) => unknown;
    export default parse;
}
