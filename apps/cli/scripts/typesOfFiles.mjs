// The type errors in the named files of apps/cli, apps/ui and apps/server, tests too, in seconds: it reads the packages'
// sources instead of building their declarations first, and asks the compiler about the named files only.
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { selectTypeScriptCompiler } from '../../../scripts/workspaces/resolveTypeScriptCliInvocation.mjs';

const require = createRequire(import.meta.url);

/** The errors as text for each app, as the compiler prints them. Files are named from the repository root. */
export async function typesOfFiles(root, named) {
  const files = named.map(file => file.replace(/^\.\//, '')).filter(file => /^apps\/(cli|ui|server)\/.*\.tsx?$/.test(file) && !file.endsWith('.d.ts') && existsSync(join(root, file)));
  const errors = [];
  for (const app of ['cli', 'ui', 'server']) {
    const withApp = [];
    const inGroup = async group => {
      if (!group.length) return;
      const found = await check(root, `apps/${app}`, group);
      if (found) return void errors.push(...found);
      // Tests with App code stand apart, as in the whole check: React Native's types would replace Node's for all others.
      if (group.length === 1) return void withApp.push(...group);
      const middle = group.length >> 1;
      await inGroup(group.slice(0, middle)); await inGroup(group.slice(middle));
    };
    await inGroup(files.filter(file => file.startsWith(`apps/${app}/`)).map(file => file.slice(`apps/${app}/`.length)));
    if (withApp.length) errors.push(...await check(root, `apps/${app}`, withApp, true));
  }
  return { files, errors };
}

/** Nothing when files of the command line turn out to bring App code along, unless that is expected. */
async function check(root, folder, files, withApp = false) {
  const config = join(root, folder, `tsconfig.files.${process.pid}.json`), nothing = config.replace(/json$/, 'd.ts');
  const native = folder === 'apps/ui' ? ['react-native', 'react-native-legacy-deep-imports'] : [];
  // The plugins' sources lead to their screens. The command line has nothing to do with these.
  const none = withApp ? {} : Object.fromEntries(['@happier-dev/plugin-ui', '@happier-dev/plugin-ui/*', 'react-native', 'react-native-svg'].map(name => [name, [`./${relative(join(root, folder), nothing)}`]]));
  let api;
  try {
    writeFileSync(nothing, 'export {};\n');
    writeFileSync(config, JSON.stringify({
      extends: withApp ? './tsconfig.test-ui.json' : './tsconfig.json',
      compilerOptions: {
        incremental: false, composite: false, tsBuildInfoFile: null, noEmit: true, declaration: true, rootDir: '../..',
        customConditions: [...native, 'happier-source'],
        ...(folder === 'apps/cli' ? { paths: { '@/*': ['./src/*'], ...none } } : {}),
      },
      references: [], include: ['*.d.ts', 'src/**/*.d.ts', 'sources/**/*.d.ts'], exclude: [], files,
    }));
    const { compiler } = selectTypeScriptCompiler({ args: ['-p', config], workspaceDir: root });
    const { API, formatDiagnostics } = await import(pathToFileURL(require.resolve(compiler === 'tsrs' ? 'tsrs/unstable/sync' : '@typescript/native/sync')));
    api = new API({ cwd: root });
    const { fileNames, options } = api.parseConfigFile(config), program = api.createProgram(fileNames, options);
    if (folder === 'apps/cli' && !withApp && program.getSourceFileNames().some(name => name.startsWith(join(root, 'apps/ui/sources/')))) return undefined;
    const asked = files.map(file => join(root, folder, file));
    const found = [program.getSyntacticDiagnostics(asked), program.getSemanticDiagnostics(asked), program.getDeclarationDiagnostics(asked)].flat();
    return [...new Set(found.map(one => formatDiagnostics([one], api).replaceAll(`${root}/`, '').trimEnd()))];
  } finally {
    api?.close();
    rmSync(config, { force: true }); rmSync(nothing, { force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const started = Date.now();
  const { files, errors } = await typesOfFiles(fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, ''), process.argv.slice(2));
  if (!files.length) { console.error('Name files under apps/cli, apps/ui or apps/server, from the repository root.'); process.exit(64); }
  if (errors.length) console.log(errors.join('\n'));
  console.log(`${errors.length} type errors in these ${files.length} files, ${Math.round((Date.now() - started) / 1000)} s. Not seen here: errors in files that use what you changed (name them too), browser names in code for Node, types that can't be named (TS2883). LANDED-types.txt decides after the landing.`);
  process.exit(errors.length ? 1 : 0);
}
