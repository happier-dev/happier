import * as privacyKit from 'privacy-kit';
import { REPORT_SNAPSHOT_RENDER_PATH_V1, ReportSnapshotRenderRequestV1Schema, ReportSnapshotRenderResponseV1Schema,
  ReportSnapshotRenderUnavailableV1Schema } from '@happier-dev/protocol/reports/reportRenderV1';
import { REPORT_SNAPSHOT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { readArtifactForCaller } from '@/app/artifacts/artifactAccessService';
import type { Fastify } from '@/app/api/types';
import { asServerProtocolZod } from '@/app/api/utils/protocolComposableZodAdapter';
import { renderReportSnapshotHtml } from './reportHtmlRenderer';
import { renderReportSnapshotArtifact } from './reportSnapshotArtifactRenderer';

/** Authenticated Artifact read plus HTML/CID rendering for a Machine-captured Board report. */
export function registerReportRoutes(app: Fastify): void {
  app.post(REPORT_SNAPSHOT_RENDER_PATH_V1, {
    preHandler: app.authenticate,
    schema: {
      body: asServerProtocolZod(ReportSnapshotRenderRequestV1Schema),
      response: {
        200: asServerProtocolZod(ReportSnapshotRenderResponseV1Schema),
        409: asServerProtocolZod(ReportSnapshotRenderUnavailableV1Schema),
      },
    },
  }, async (request, reply) => {
    const read = await readArtifactForCaller({ actorAccountId: request.userId, artifactId: request.body.artifactId });
    if (!read.ok || read.artifact.kindHint !== REPORT_SNAPSHOT_ARTIFACT_KIND_V1) return reply.code(409).send({ error: 'report_snapshot_unavailable' });
    // An authenticated Machine deliberately carries a frozen E2EE snapshot only for this render.
    // The server authorizes the referenced Artifact first and never persists the disclosed content.
    if (read.artifact.encryptionMode === 'e2ee') {
      if (!request.body.oneTimeSnapshot) return reply.code(409).send({ error: 'report_render_disclosure_required' });
      const rendered = await renderReportSnapshotHtml(request.body.oneTimeSnapshot.snapshot);
      return reply.send({ html: rendered.html, attachments: rendered.attachments.map(attachment => ({
        ...(attachment.cid ? { cid: attachment.cid } : {}), filename: attachment.filename, mime: attachment.mime,
        bytesBase64: privacyKit.encodeBase64(attachment.bytes),
      })) });
    }
    const rendered = await renderReportSnapshotArtifact({ encryptionMode: read.artifact.encryptionMode, body: read.artifact.body });
    if (rendered.kind === 'unavailable') return reply.code(409).send({ error: rendered.errorCode });
    return reply.send({ html: rendered.html, attachments: rendered.attachments.map(attachment => ({
      ...(attachment.cid ? { cid: attachment.cid } : {}), filename: attachment.filename, mime: attachment.mime,
      bytesBase64: privacyKit.encodeBase64(attachment.bytes),
    })) });
  });
}
