export function hasGitBinaryPatchMarker(patch: string): boolean {
    // Git separates diff lines with LF. CR can occur inside hunk content.
    return /(?:^|\n)(?:GIT binary patch|Binary files [^\n]+ and [^\n]+ differ)\r?(?:\n|$)/u.test(patch);
}
