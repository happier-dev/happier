import { basename, isAbsolute } from 'node:path';
import { parseArgs } from '../cli/args.mjs';

export const sourceRevisionUploadFileNamePattern = /^source-revision-.+\.json\.gz$/;

/** Read only the non-secret descriptor operand from the reload/producer's
 * own worker request. A waiting worker need not have opened that upload yet. */
export function readSourceRevisionUploadCommandPaths(argv) {
  const index = argv.findIndex(arg => arg.endsWith('/runtime/launch/prepareSourceRuntimeReload.mjs')
    || arg.endsWith('/dev_targets/source_runtime_producer.mjs'));
  if (index < 0 || argv[index + 1] !== '--worker') return [];
  let request;
  try { request = JSON.parse(argv[index + 2]); }
  catch { return []; }
  const path = argv[index].endsWith('/prepareSourceRuntimeReload.mjs')
    ? parseArgs(request?.args).kv.get('--source-revision') : request?.sourceRevision?.descriptorPath;
  return typeof path === 'string' && isAbsolute(path) && sourceRevisionUploadFileNamePattern.test(basename(path)) ? [path] : [];
}
