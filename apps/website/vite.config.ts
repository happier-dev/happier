import { defineConfig, normalizePath, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { resolveBuildCatalogServiceUrl } from '../../packages/cli-common/src/happierCloud';
import { communityIndexCatalogUrlV1 } from '../../packages/protocol/src/registries/registrySourcesV1';
import { isSvgAndroidTouchSoundImport } from '../../packages/plugin-sdk/src/ui/build/isSvgAndroidTouchSoundImport';
import { publicViewerTextModule } from '../../scripts/workspaces/publicViewerAppAliases.mjs';
import { storyCards } from './scripts/generate-story-cards.mjs';
import { projectRouteHtml } from './scripts/projectRouteHtml.mjs';
import { rebaseDocsLinks, renderSiteOrigin, websiteDeployment } from './scripts/siteDeployment.mjs';
import { productionSupporterCheckoutProblem } from './src/r11/engines/supporterCheckout';

function webNativeOnlyModules(): Plugin {
    const stub = path.resolve(import.meta.dirname, '../server/scripts/publicRendererNativeOnlyStub.mjs');
    return {
        name: 'happier:native-only-modules',
        enforce: 'pre',
        resolveId(request, importer) {
            return isSvgAndroidTouchSoundImport(request, importer) ? stub : undefined;
        },
    };
}

const APP_SOURCES = path.resolve(import.meta.dirname, '../ui/sources');

/** An app viewer on this site takes its words from the public viewers' English module, as on a public link. */
function publicViewerWords(): Plugin {
    return {
        name: 'happier:public-viewer-words',
        enforce: 'pre',
        resolveId(request) {
            if (!path.isAbsolute(request)) return undefined;
            const words = publicViewerTextModule(normalizePath(path.relative(APP_SOURCES, request)));
            return words === undefined ? undefined : path.join(APP_SOURCES, words);
        },
    };
}

/**
 * One config, two builds.
 *
 *   vite build                                → dist/      (client bundle + shell HTML)
 *   vite build --ssr src/entry-server.tsx     → dist/.ssr/  (build-time renderer)
 *
 * scripts/prerender.mjs then runs the SSR bundle and pastes the markup into
 * dist/index.html, so the deployed page carries its own text instead of an
 * empty <div id="root">. See package.json "build".
 */
/**
 * Refuse to produce a production bundle with no analytics key.
 *
 * The mobile app's PostHog wiring degrades silently when its env var is absent
 * (apps/ui/sources/track/tracking.ts:40 — `tracking` just becomes `null`), which
 * is how a project can go a year without a single $pageview and nobody notice.
 * On the web the cost of that mistake is a deploy nobody can measure, so it is a
 * build failure instead. `vite dev` and `vite preview` are unaffected: a missing
 * key locally means "no analytics in dev", which is correct.
 */
function assertAnalyticsKey(mode: string) {
    return {
        name: 'happier:assert-analytics-key',
        apply: 'build' as const,
        config() {
            if (mode !== 'production') return;
            // Defined-but-empty is an explicit, deliberate "build without
            // analytics" (forks, air-gapped mirrors). Undefined is a mistake.
            if (process.env.VITE_POSTHOG_KEY !== undefined) return;
            throw new Error(
                'VITE_POSTHOG_KEY is not set. happier.dev has never recorded a $pageview; ' +
                    'shipping another unmeasured build is not an accident worth repeating. ' +
                    'Set the POSTHOG_API_KEY repository variable the release workflow passes in as VITE_POSTHOG_KEY, ' +
                    'or export VITE_POSTHOG_KEY="" to build an intentionally blind bundle.',
            );
        },
    };
}

/**
 * The release workflow sets WEBSITE_TARGET. For production, a link pair the page would refuse silently ships the web
 * app offer instead of checkout, and a sandbox link would take test payments, so either fails the build. The rule is
 * the page's own (supporterCheckout.ts).
 */
export function assertSupporterCheckoutLinks(): Plugin {
    return {
        name: 'happier:assert-supporter-checkout-links',
        apply: 'build',
        configResolved({ env }) {
            if (process.env.WEBSITE_TARGET !== 'production') return;
            const problem = productionSupporterCheckoutProblem(env.VITE_POLAR_SUPPORTER_ONCE_CHECKOUT_URL, env.VITE_POLAR_SUPPORTER_MONTHLY_CHECKOUT_URL);
            if (problem) throw new Error(problem);
        },
    };
}

/**
 * ONE ROLLUP INPUT PER PRERENDERED PAGE, DISCOVERED FROM DISK.
 *
 * The site used to ship a single bundle holding all 21 pages — 499 KB raw / 153
 * KB gzip, 27% of it site copy — because index.html loaded one entry
 * (src/main.tsx) that reached src/routes.tsx, and the route table imports every
 * page component there is. React needs that same data to hydrate, so a reader of
 * /security downloaded the copy for twenty pages they will never open.
 *
 * Each file in src/entries/ is now its own entry, naming exactly one page. This
 * function does NOT know the route table, the locale list, or how many pages
 * there are: it reads the directory. src/entry-server.tsx computes which entry
 * each (route, locale) pair needs, and scripts/prerender.mjs fails the build
 * naming the missing file if the two disagree — so a new route or a new locale
 * cannot silently ship an un-hydrated page, and nothing here has to be counted.
 *
 * Files beginning with `_` are the shared halves (_mount.tsx, _agent.tsx) rather
 * than pages, so they are skipped as inputs; Rollup still emits them, once, as
 * chunks the entries that need them share.
 */
const ENTRY_DIR = path.resolve(import.meta.dirname, 'src/entries');
const SOURCE_DIR = normalizePath(path.resolve(import.meta.dirname, 'src')) + '/';

function deploymentLinks({ siteOrigin, docsOrigin }: ReturnType<typeof websiteDeployment>) {
    return {
        name: 'happier:deployment-links',
        enforce: 'pre' as const,
        transformIndexHtml(html: string) {
            return renderSiteOrigin(html, siteOrigin);
        },
        transform(source: string, id: string) {
            // Rewrite the authored links for both the prerenderer and the browser bundle.
            if (!id.startsWith(SOURCE_DIR)) return;
            const code = rebaseDocsLinks(source, docsOrigin);
            if (code !== source) return { code, map: null };
        },
    };
}

function developmentPages(): Plugin {
    return {
        name: 'happier:development-pages',
        apply: 'serve',
        async transformIndexHtml(html, { server, originalUrl }) {
            if (!server || !originalUrl) return;
            const pathname = new URL(originalUrl, 'http://localhost').pathname;
            const { renderDevPage } = await server.ssrLoadModule('/src/entry-server.tsx') as typeof import('./src/entry-server');
            const page = renderDevPage(pathname);
            if (page) return projectRouteHtml(html, page, page.body);
        },
    };
}

function routeEntryInputs(): Record<string, string> {
    const files = readdirSync(ENTRY_DIR).filter((f) => f.endsWith('.tsx') && !f.startsWith('_'));
    if (files.length === 0) {
        throw new Error(
            `src/entries/ contains no page entries. Every route in ROUTES (src/routes.tsx) ` +
                'needs one — see src/entries/_names.ts for the naming rule.',
        );
    }
    // `route-` prefixed so an entry can never collide with the `index` HTML
    // input, and so the emitted chunk is legible in dist/ and in the perf
    // report: assets/route-security-<hash>.js.
    return Object.fromEntries(
        files.map((f) => [`route-${f.slice(0, -'.tsx'.length)}`, path.join(ENTRY_DIR, f)]),
    );
}

const deployment = websiteDeployment();

function buildPlansSnapshot(mode: string): string {
    if (mode !== 'production') return 'null';
    try {
        return JSON.stringify(JSON.parse(readFileSync(path.resolve(import.meta.dirname, '.generated/cloud-plans.json'), 'utf8')));
    } catch {
        return 'null';
    }
}

export default defineConfig(({ isSsrBuild, mode }) => ({
    // The sitemap is NOT a plugin any more. As a closeBundle hook it ran before
    // scripts/prerender.mjs had written a single route file, so its "every route
    // has a built page" assertion could only ever check the empty shell Vite
    // itself emitted. It now runs from the prerenderer, after every file exists
    // — see scripts/sitemap.mjs.
    plugins: [react(), assertAnalyticsKey(mode), assertSupporterCheckoutLinks(), deploymentLinks(deployment), developmentPages(), webNativeOnlyModules(), publicViewerWords(), storyCards()],
    optimizeDeps: {
        // Vite prebundles dependencies separately from its application transforms.
        rolldownOptions: { plugins: [webNativeOnlyModules()] },
    },
    define: {
        'import.meta.env.HAPPIER_SITE_ORIGIN': JSON.stringify(deployment.siteOrigin),
        'import.meta.env.HAPPIER_COMMUNITY_CATALOG_URL': JSON.stringify(communityIndexCatalogUrlV1(resolveBuildCatalogServiceUrl())),
        __HAPPIER_PUBLIC_PLANS__: buildPlansSnapshot(mode),
        // The same Home /plans reads today's availability from, live and uncached (pages/plans.js).
        __HAPPIER_PUBLIC_PLANS_URL__: JSON.stringify(mode === 'production' ? process.env.HAPPIER_WEBSITE_PLANS_URL || null : null),
        __DEV__: JSON.stringify(mode !== 'production'),
    },
    resolve: {
        // Shared Store source is also imported from apps/ui. Resolve its Design
        // adapter from the Website's dependency graph on both builds.
        dedupe: ['preact', '@happier-dev/plugins-design'],
        alias: {
            // Website source imports itself by relative path, so `@/` only ever comes from an app viewer the Store
            // preview loads (publicViewerWords).
            '@': APP_SOURCES,
            /*
             * PREACT, NOT REACT, IN THE SHIPPED BUNDLE.
             *
             * react + react-dom + scheduler is 59 KB gzip of the 134 KB every
             * route on this site shares, and it is the same 59 KB on a page
             * whose only interactive parts are a theme toggle, a locale
             * switcher and an analytics opt-out. preact/compat is the same API
             * surface at roughly a tenth of the weight.
             *
             * The aliases are on `resolve`, not on the source: nothing under
             * src/ imports preact, every file still says `react`, and the
             * accuracy suites still typecheck against @types/react. Swapping
             * the alias back is a two-line revert with no source churn.
             *
             * `react-dom/server` must map to a real renderer or
             * scripts/prerender.mjs loses renderToString — the SSR bundle is
             * the one place react-dom/server is imported (src/entry-server.tsx).
             *
             * `react/jsx-runtime` is listed because @vitejs/plugin-react emits
             * `jsx`/`jsxs` imports from it in every compiled file; without the
             * entry each one resolves back to real React and both libraries end
             * up in the bundle.
             */
            /*
             * ORDER IS LOAD-BEARING. Vite turns this object into an array of
             * prefix matchers in key order and takes the FIRST hit, so every
             * subpath has to precede its own bare package or it never matches.
             * The first version listed `react-dom` above `react-dom/server`,
             * which sent the SSR entry to preact/compat instead of the
             * renderer — prerender then recursed until the stack blew, with
             * "Maximum call stack size exceeded" and no file named.
             *
             * `preact/compat/server` is the real export; `preact-render-to-string/compat`
             * (which the first version used) does not exist — that package
             * publishes only `.`, `./jsx`, `./stream` and `./stream-node`.
             */
            // The Store's Workflow Map mounts shared native presentation on the browser host.
            'react-native': 'react-native-web',
            'react-native-svg': 'react-native-svg/lib/module/elements.web.js',
            'react-dom/server': 'preact/compat/server',
            'react-dom/client': 'preact/compat/client',
            'react-dom/test-utils': 'preact/test-utils',
            'react-dom': 'preact/compat',
            'react/jsx-runtime': 'preact/jsx-runtime',
            'react/jsx-dev-runtime': 'preact/jsx-dev-runtime',
            react: 'preact/compat',
        },
    },
    // The hoisted workspace also has Preact 10. Resolve the Website's Preact
    // and its SSR renderer together so both share the same hook state.
    ssr: { noExternal: ['preact', 'preact-render-to-string'] },
    build: isSsrBuild
        ? {
              // A subdirectory keeps the client and renderer under one artifact
              // owner without letting the SSR invocation clear the client build.
              // prerender.mjs removes it before deployment.
              outDir: 'dist/.ssr',
              emptyOutDir: false,
              copyPublicDir: false,
              ssr: true,
              // Node ESM output; prerender.mjs imports it with a dynamic import().
              rolldownOptions: {
                  output: { format: 'es', entryFileNames: 'entry-server.js' },
              },
          }
          : {
              outDir: 'dist',
              emptyOutDir: true,
              // Gives the performance gate the exact static entry graph so
              // lazily loaded analytics code is not misclassified as first paint.
              // With one entry per route it is also how scripts/prerender.mjs
              // finds the hashed chunk each page must load, so it is now
              // load-bearing for correctness and not only for measurement.
              manifest: true,
              /**
               * ONE STYLESHEET FOR THE WHOLE SITE, ON PURPOSE.
               *
               * Vite injects <link rel="stylesheet"> into HTML inputs, and there
               * is exactly one HTML input — the shell — which prerender.mjs
               * copies to every page. Per-entry CSS would therefore be emitted
               * as files no page ever links: every route would carry the shell's
               * link and nothing else. There is no per-route CSS to win anyway
               * (one Tailwind build, 7.5 KB gzip), so the split is all risk and
               * no prize. scripts/prerender.mjs asserts the shell really did get
               * a stylesheet link, so this assumption cannot fail quietly.
               */
              cssCodeSplit: false,
              rolldownOptions: {
                  input: {
                      // The shell. Still the only HTML input: it is what Vite
                      // injects the stylesheet and the icons into, and what
                      // prerender.mjs uses as the template for every page.
                      index: path.resolve(import.meta.dirname, 'index.html'),
                      ...routeEntryInputs(),
                  },
                  output: {
                      /**
                       * REACT IS EMITTED ONCE, NOT ONCE PER ROUTE.
                       *
                       * This is the failure mode that would make splitting worse
                       * than not splitting: 21 entries each carrying their own
                       * copy of react-dom (~140 KB raw) is a site that got
                       * slower for everyone. Rollup's automatic chunking would
                       * usually hoist a module shared by every entry, but
                       * "usually" is not a guarantee anyone should ship a
                       * homepage on, so react/react-dom/scheduler/jsx-runtime
                       * are pinned to one named chunk and
                       * scripts/assert-perf-budget.mjs fails the build unless
                       * dist/ holds exactly one vendor-react file AND every
                       * route entry statically imports it.
                       *
                       * Deliberately react only. posthog-js is loaded with a
                       * dynamic `import()` (src/analytics/analytics.ts:199) so
                       * it stays off the critical path; naming it here would
                       * drag 40 KB of analytics into the first paint of every
                       * page.
                       */
                      codeSplitting: {
                          groups: [{
                              name: 'vendor-react',
                              test: /node_modules[/\\](react|react-dom|scheduler|preact|preact-render-to-string)[/\\]/,
                          }],
                      },
                  },
              },
          },
    server: {
        port: 5173,
        host: true,
        allowedHosts: ['localhost', '127.0.0.1', '100.79.179.31', 'leeroy-mbp'],
        // stats.happier.dev allowlists only the production origins for CORS, so a
        // direct fetch from localhost is always blocked and the counters can only
        // ever show their fallbacks in dev. Proxying makes it same-origin.
        // See statsUrl() in src/components/publicStats.ts.
        proxy: {
            '/__stats': {
                target: 'https://stats.happier.dev',
                changeOrigin: true,
                rewrite: (path) => path.replace(/^\/__stats/, ''),
            },
            // Mirrors functions/ingest/[[path]].ts so `vite dev` exercises the
            // same first-party ingest path production uses. Without it every
            // dev event 404s and the wiring is only ever tested in production.
            '/ingest/static': {
                target: 'https://eu-assets.i.posthog.com',
                changeOrigin: true,
                rewrite: (path) => path.replace(/^\/ingest/, ''),
            },
            '/ingest': {
                target: 'https://eu.i.posthog.com',
                changeOrigin: true,
                rewrite: (path) => path.replace(/^\/ingest/, ''),
            },
        },
    },
}));
