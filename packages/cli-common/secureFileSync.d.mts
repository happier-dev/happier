export type SecureFileAclSync = Readonly<{
  applyAndVerify(input: { path: string; kind: 'file' | 'directory' }): void;
  verify(input: { path: string; kind: 'file' | 'directory' }): void;
}>;
export function writeExclusiveSecureFileSync(path: string, contents: string, windowsAcl?: SecureFileAclSync): void;
