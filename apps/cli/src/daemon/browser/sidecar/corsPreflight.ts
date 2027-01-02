export function isBrowserCorsPreflight(method: string, headerNames: readonly string[]): boolean {
    return method === 'OPTIONS' && headerNames.some(name => name.toLowerCase() === 'access-control-request-method');
}
