type ReactDom = typeof import('react-dom');

let cachedReactDom: ReactDom | null = null;

export function requireReactDOM(): ReactDom {
    // Shared modules load this on native too. Web callers use the web module;
    // keep the fallback lazy for hosts that resolve the generic entry.
    return cachedReactDom ??= require('react-dom') as ReactDom;
}

export async function preloadReactDOM(): Promise<ReactDom> {
    return requireReactDOM();
}
