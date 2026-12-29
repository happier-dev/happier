import { readSourceRevisionGit, reportGeneratedMismatch } from './source_revision_selection.mjs';

// REPOSITORY COMMIT: for starts that are shell scripts.
const [repoDir, commit] = process.argv.slice(2);
const revision = (await readSourceRevisionGit(repoDir, ['rev-parse', '--verify', `${commit}^{commit}`])).toString().trim();
await reportGeneratedMismatch({ repoDir, revision });
