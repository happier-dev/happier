import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWebAppContentSecurityPolicy, WEB_APP_EMBED_PATH_PREFIX, WEB_APP_STANDALONE_DOCUMENT_PATHS } from '@happier-dev/protocol/webAppCsp';

/** Project each exported HTML document's trusted script hashes into nginx. */
export async function writeWebAppCsp({ htmlDir, outputPath, standaloneLocationsPath }) {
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

  // Standalone documents must bypass both runtime configuration injection and SPA fallback.
  const locations = WEB_APP_STANDALONE_DOCUMENT_PATHS.map(pathname => `location = ${pathname} {
    root /usr/share/nginx/html;
    add_header Cache-Control "no-store";
    add_header Content-Security-Policy "$happier_webapp_csp" always;
    add_header Content-Security-Policy-Report-Only "$happier_webapp_csp_report_only" always;
    sub_filter "<head>" "<head>";
    error_page 404 = @standalone_document_not_found;
    try_files $uri =404;
}`);
  const missing = 'location @standalone_document_not_found { return 404; }';
  await writeFile(standaloneLocationsPath, [...locations, missing, ''].join('\n\n'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [htmlDir, outputPath, standaloneLocationsPath] = process.argv.slice(2);
  if (!htmlDir || !outputPath || !standaloneLocationsPath) {
    throw new Error('Usage: writeWebAppCsp.mjs <export directory> <nginx map path> <nginx standalone locations path>');
  }
  await writeWebAppCsp({ htmlDir, outputPath, standaloneLocationsPath });
}
