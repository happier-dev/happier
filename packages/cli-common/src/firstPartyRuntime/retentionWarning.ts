export function warnFirstPartyRetentionObservationUnavailable(onWarning?: (message: string) => void): void {
  warn('Skipped older payload cleanup because ps/lsof could not establish whether versions are in use; older versions were retained.', onWarning);
}

/** The new version is in use already, so a failed cleanup never turns the installation into a failure. */
export function warnFirstPartyRetentionAfterInstallFailed(onWarning?: (message: string) => void): void {
  warn('Happier is installed; older versions on that computer could not be removed and were retained.', onWarning);
}

function warn(message: string, onWarning?: (message: string) => void): void {
  if (onWarning) onWarning(message);
  else if (typeof process !== 'undefined' && process.stderr?.write) process.stderr.write(`[happier] ${message}\n`);
  else console.warn(`[happier] ${message}`);
}
