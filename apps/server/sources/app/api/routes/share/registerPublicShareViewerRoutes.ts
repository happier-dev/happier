import { z } from "zod/mini";
import { resolveBuildCatalogServiceUrl } from '@happier-dev/cli-common/happierCloud';
import type { Fastify } from "../../types";
import { createHomeCommunitySourceV1 } from '@happier-dev/protocol/registries/registrySourcesV1';
import { resolveConfiguredPublicServerUrl, resolveEffectiveWebappBaseUrl } from '@/app/serverUrls/effectiveServerUrls';
import { resolveStoredContentPublicShareDelivery } from '@/app/share/storedContentPublicShareOrigin';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { readHomePublicReleaseChannels } from '@/config/serverConfigRegistry';
import { ARTIFACT_HTML_SHELL_CSP_V1 } from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';
import { renderPublicShareViewerLandingHtml } from './publicShareViewerLanding';

// Encrypted stored policy is opened by the viewer. The canonical shell ceiling
// permits HTTPS; each opaque guest applies its own admitted, narrower policy.
const csp = `${ARTIFACT_HTML_SHELL_CSP_V1}; frame-ancestors 'none'`;

let publicShareViewerAssets: Promise<typeof import('./publicShareViewerBundle.generated')> | undefined;

/** Load the index on first demand. Only the requested script materializes. */
export function loadPublicShareViewerAssets(): Promise<typeof import('./publicShareViewerBundle.generated')> {
    return publicShareViewerAssets ??= import('./publicShareViewerBundle.generated');
}

/** Static delivery uses configured origins; every content request admits its own share. */
export function registerPublicShareViewerRoutes(app: Fastify): void {
    const schema = { params: z.strictObject({ id: z.string().check(z.minLength(1)) }) };
    for (const [path, asset] of [
        ["/s/:id", "landing"],
        ["/s/:id/viewer.js", "legacy"],
        ["/s/_viewer/:id.js", "module"],
    ] as const) {
        app.get(path, { schema }, async (request, reply) => {
            reply.header("Cache-Control", "no-store");
            reply.header("Referrer-Policy", "no-referrer");
            reply.header("X-Content-Type-Options", "nosniff");
            reply.header("Cross-Origin-Resource-Policy", "same-origin");
            const configEnv = await readRequestHomeEnv(request);
            // Static bytes need only the configured viewer host, not a share lookup.
            // The content API separately binds that host to the actual subject.
            const delivery = resolveStoredContentPublicShareDelivery(request.hostname.split('.')[0]!, configEnv);
            const configuredHost = delivery && new URL(delivery.origin).hostname === request.hostname;
            const mainHost = configuredHost && delivery.mode === 'main-origin';
            if (!configuredHost || request.headers.authorization || (request.headers.cookie && !mainHost)) {
                return reply.code(404).send({ error: 'public_share_unavailable' });
            }
            // This static client contains no subject bytes. It must remain loadable
            // after revocation so the same viewer can render its unavailable state.
            // Isolated static delivery remains share-independent; main-origin cookie
            // admission uses only the configured HTTPS hostname, never an Account.
            const assets = await loadPublicShareViewerAssets();
            const entryUrl = `/s/_viewer/${assets.publicShareViewerEntryId}.js`;
            if (asset === 'legacy') {
                return reply.type("application/javascript; charset=utf-8").send(`void import(${JSON.stringify(entryUrl)});`);
            }
            if (asset === 'module') {
                const script = assets.readPublicShareViewerAsset(request.params.id);
                if (script === undefined) {
                    return reply.code(404).send({ error: 'public_share_unavailable' });
                }
                reply.header("Cache-Control", "public, max-age=31536000, immutable");
                return reply.type("application/javascript; charset=utf-8").send(script);
            }
            reply.header("Content-Security-Policy", csp);
            reply.header("Cross-Origin-Opener-Policy", "same-origin");
            reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
            // Issued from the same public address the Store uses for this Home's catalog.
            const publicUrl = resolveConfiguredPublicServerUrl(configEnv);
            const html = renderPublicShareViewerLandingHtml({
                entryUrl, delivery: delivery.mode, appUrl: resolveEffectiveWebappBaseUrl(configEnv),
                buildCatalogServiceUrl: resolveBuildCatalogServiceUrl(undefined, readHomePublicReleaseChannels(configEnv).catalog),
                ...(publicUrl ? { homeCommunitySourceId: createHomeCommunitySourceV1({ indexUrl: publicUrl, title: '' }).id } : {}),
            });
            return reply.type("text/html; charset=utf-8").send(html);
        });
    }
}
