import * as ReactDom from 'react-dom';

export function requireReactDOM(): typeof ReactDom {
    return ReactDom;
}

export async function preloadReactDOM(): Promise<typeof ReactDom> {
    return ReactDom;
}
