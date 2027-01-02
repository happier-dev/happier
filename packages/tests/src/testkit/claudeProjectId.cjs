const { realpathSync } = require('node:fs');
const path = require('node:path');

// Claude Code's own rule: 200 characters, longer paths end in a hash of the whole path.
const CLAUDE_PROJECT_ID_MAX_LENGTH = 200;

function resolveClaudeProjectId(workingDirectory) {
  const absoluteWorkingDirectory = path.resolve(String(workingDirectory ?? ''));
  let resolvedWorkingDirectory = absoluteWorkingDirectory;
  try {
    resolvedWorkingDirectory = realpathSync(absoluteWorkingDirectory);
  } catch {
    // Match the production owner: nonexistent paths retain their absolute spelling.
  }
  const projectId = resolvedWorkingDirectory.replace(/[^a-zA-Z0-9]/g, '-');
  if (projectId.length <= CLAUDE_PROJECT_ID_MAX_LENGTH) {
    return projectId;
  }
  let hash = 0;
  for (let index = 0; index < resolvedWorkingDirectory.length; index += 1) {
    hash = ((hash << 5) - hash + resolvedWorkingDirectory.charCodeAt(index)) | 0;
  }
  return `${projectId.slice(0, CLAUDE_PROJECT_ID_MAX_LENGTH)}-${Math.abs(hash).toString(36)}`;
}

module.exports = {
  resolveClaudeProjectId,
};
