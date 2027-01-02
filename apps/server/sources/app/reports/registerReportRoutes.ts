import * as privacyKit from 'privacy-kit';
import { REPORT_SNAPSHOT_RENDER_PATH_V1, ReportSnapshotRenderRequestV1Schema, ReportSnapshotRenderResponseV1Schema,
  ReportSnapshotRenderUnavailableV1Schema } from '@happier-dev/protocol/reports/reportRenderV1';
import { REPORT_SNAPSHOT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { readArtifactForCaller, readArtifactForCallerInTx, readBodiesForAdmittedArtifactHeadersInTx } from '@/app/artifacts/artifactAccessService';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import type { Fastify } from '@/app/api/types';
import { asServerProtocolZod } from '@/app/api/utils/protocolComposableZodAdapter';
import { captureReadSnapshot } from '@/storage/captureReadSnapshot';
import { renderReportSnapshotHtml, renderShownReportPdf, type RenderedReportHtml } from './reportHtmlRenderer';
import { renderReportSnapshotArtifact } from './reportSnapshotArtifactRenderer';

type ReportRenderArtifactRead =
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{ kind: 'e2ee' }>
  | Readonly<{ kind: 'plain'; body: Uint8Array }>;

const reportAnswer = (rendered: RenderedReportHtml) => ({ html: rendered.html, attachments: rendered.attachments.map(attachment => ({
  ...(attachment.cid ? { cid: attachment.cid } : {}), filename: attachment.filename, mime: attachment.mime,
  bytesBase64: privacyKit.encodeBase64(attachment.bytes),
})) });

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
    // A person downloads the report their App shows. It is theirs already, so nothing is read or kept here.
    if ('shownSnapshot' in request.body) {
      const rendered = await renderShownReportPdf(request.body);
      if (!rendered) return reply.code(409).send({ error: 'report_snapshot_unavailable' });
      return reply.send(reportAnswer(rendered));
    }
    const { artifactId, oneTimeSnapshot, pdf } = request.body;
    const readInput = { actorAccountId: request.userId, artifactId,
      authentication: readSessionAccessAuthenticationFromRequest(request) };
    const read: ReportRenderArtifactRead = oneTimeSnapshot
      ? await captureReadSnapshot<ReportRenderArtifactRead>(async tx => {
          const header = await readArtifactForCallerInTx(tx, { ...readInput, projection: 'headers' });
          if (!header.ok || header.artifact.kindHint !== REPORT_SNAPSHOT_ARTIFACT_KIND_V1) return { kind: 'unavailable' };
          if (header.artifact.encryptionMode === 'e2ee') return { kind: 'e2ee' };
          const [full] = await readBodiesForAdmittedArtifactHeadersInTx(tx, new Map([[header.artifact.id, header.artifact]]));
          return full ? { kind: 'plain', body: full.body } : { kind: 'unavailable' };
        }, { transactionClass: 'artifact-read' })
      : await (async (): Promise<ReportRenderArtifactRead> => {
          const full = await readArtifactForCaller(readInput);
          if (!full.ok || full.artifact.kindHint !== REPORT_SNAPSHOT_ARTIFACT_KIND_V1) return { kind: 'unavailable' };
          if (full.artifact.encryptionMode === 'e2ee') return { kind: 'e2ee' };
          return { kind: 'plain', body: full.artifact.body };
        })();
    if (read.kind === 'unavailable') return reply.code(409).send({ error: 'report_snapshot_unavailable' });
    // An authenticated Machine deliberately carries a frozen E2EE snapshot only for this render.
    // The server authorizes the referenced Artifact first and never persists the disclosed content.
    if (read.kind === 'e2ee') {
      if (!oneTimeSnapshot) return reply.code(409).send({ error: 'report_render_disclosure_required' });
      return reply.send(reportAnswer(await renderReportSnapshotHtml(oneTimeSnapshot.snapshot, { pdf })));
    }
    const rendered = await renderReportSnapshotArtifact({ encryptionMode: 'plain', body: read.body, pdf });
    if (rendered.kind === 'unavailable') return reply.code(409).send({ error: rendered.errorCode });
    return reply.send(reportAnswer(rendered));
  });
}
