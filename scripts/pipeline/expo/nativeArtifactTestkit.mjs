import fs from 'node:fs';
import path from 'node:path';

export function artifactPreparationProcessBoundary(dir) {
  const preload = path.join(dir, 'artifact-preparation-process.mjs');
  // The preparation executable is the process boundary. Its publication/key and
  // native-project lifecycle are exercised by withReactNativeAndroidArtifact.test.
  fs.writeFileSync(preload, `
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const execute = childProcess.execFileSync;
childProcess.execFileSync = (command, args, options) => {
  if (args?.[0]?.endsWith('/buildReactNativeAndroidArtifact.mjs')) {
    if (process.env.COMMAND_LOG) fs.appendFileSync(process.env.COMMAND_LOG, 'aar-prepare ' + options.env.APP_ENV + ' ' + options.env.HAPPIER_EXPO_RUNTIME_VERSION + ' ' + args.slice(1).join(' ') + '\\n');
    return '';
  }
  return execute(command, args, options);
};
syncBuiltinESMExports();
`);
  return `${process.env.NODE_OPTIONS ?? ''} --import ${preload}`.trim();
}
