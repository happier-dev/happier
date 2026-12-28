export function findUnexpandedAuthEnvironmentReferences(
  unresolvedByName: ReadonlyMap<string, readonly string[]>,
  credentialEnvironmentVariables: readonly string[],
): string[] {
  const findings: string[] = [];
  for (const varName of new Set(credentialEnvironmentVariables)) {
    const references = unresolvedByName.get(varName);
    for (const missingVar of new Set(references)) {
      findings.push(`${varName} references \${${missingVar}} which is not defined`);
    }
  }

  return findings.sort();
}

export function buildAuthEnvUnexpandedErrorMessage(details: string[]): string {
  return (
    `Authentication will fail - environment variables not found in daemon: ${details.join('; ')}. ` +
    `Ensure these variables are set in the daemon's environment (not just your shell) before starting sessions.`
  );
}
