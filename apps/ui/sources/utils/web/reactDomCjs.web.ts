type ReactDom = typeof import('react-dom');

let cachedReactDom: ReactDom | null = null;

export function requireReactDOM(): ReactDom {
    return cachedReactDom ??= require('react-dom') as ReactDom;
}

/** Metro resolves this browser-only import without pulling React DOM into native graphs. */
export async function preloadReactDOM(): Promise<ReactDom> {
    return cachedReactDom ??= await import('react-dom');
}
