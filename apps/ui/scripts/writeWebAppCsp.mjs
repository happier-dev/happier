import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWebAppContentSecurityPolicy, WEB_APP_EMBED_PATH_PREFIX } from '@happier-dev/protocol/webAppCsp';

/** Project each exported HTML document's trusted script hashes into nginx. */
export async function writeWebAppCsp({ htmlDir, outputPath }) {
  const root = resolve(htmlDir);
  const entries = [];
  async function visit(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile() && entry.name.endsWith('.html')) {
        const pathname = '/' + relative(root, path).split(sep).join('/');
        entries.push({ pathname, html: await readFile(path, 'utf8') });
      }
    }
  }
  await visit(root);
  entries.sort((a, b) => a.pathname.localeCompare(b.pathname));
  const quote = value => JSON.stringify(value);
  const defaultPolicy = buildWebAppContentSecurityPolicy({ html: '', pathname: '/' });
  const projections = [];
  for (const { pathname, html } of entries) {
    // nginx's retained $uri/index.html candidate produces //index.html for /.
    const escaped = pathname.split('/').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('/+');
    const policy = buildWebAppContentSecurityPolicy({ html, pathname: '/', documentPathname: pathname });
    const embeddedPolicy = buildWebAppContentSecurityPolicy({ html, pathname: WEB_APP_EMBED_PATH_PREFIX, documentPathname: pathname });
    if (JSON.stringify(embeddedPolicy) !== JSON.stringify(policy)) projections.push({ match: `~^${escaped}:${WEB_APP_EMBED_PATH_PREFIX}`, policy: embeddedPolicy });
    projections.push({ match: `~^${escaped}:`, policy });
  }
  const rules = [];
  for (const [field, variable] of [['enforced', '$happier_webapp_csp'], ['reportOnly', '$happier_webapp_csp_report_only']]) {
    rules.push(`map "$uri:$request_uri" ${variable} {`, `    default ${quote(defaultPolicy[field] ?? '')};`);
    for (const { match, policy } of projections) rules.push(`    ${quote(match)} ${quote(policy[field] ?? '')};`);
    rules.push('}', '');
  }
  await writeFile(outputPath, rules.join('\n'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [htmlDir, outputPath] = process.argv.slice(2);
  if (!htmlDir || !outputPath) throw new Error('Usage: writeWebAppCsp.mjs <export directory> <nginx map path>');
  await writeWebAppCsp({ htmlDir, outputPath });
}
