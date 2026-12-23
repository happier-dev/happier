/** Checks a credential before a native loader splices its environment text into a JSON string. */
export function isLiteralInlineConfigCredential(value: string): boolean {
    // OpenCode-derived loaders parse after replacing environment references and
    // can evaluate file references introduced by that replacement.
    return value.length > 0 && !/["\\\u0000-\u001f\u007f]|\{(?:env|file):/u.test(value);
}
