/** Native Codex turn errors whose account limit is a spend cap. */
export function readCodexSpendLimitCode(code: unknown) {
    switch (code) {
        case 'apiKeySpendLimitExceeded':
        case 'projectSpendLimitExceeded':
        case 'organizationSpendLimitExceeded':
            return code;
        default:
            return undefined;
    }
}
