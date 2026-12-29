import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import * as React from 'react';

import { useFocusEffect } from '@/components/appShell/workspace/destinationRoute';
import { Modal } from '@/modal';
import { t } from '@/text';

import { BugReportDiagnosticsPreviewModal, type BugReportDiagnosticsPreviewArtifact } from '../BugReportDiagnosticsPreviewModal';
import { bugReportErrorMessage, isBugReportDiagnosticsSuperseded } from '../bugReportErrorMessage';
import { exportBugReportDiagnosticsBundle } from '../bugReportExport';
import type { BugReportDiagnosticsArtifact } from '../bugReportDiagnostics';
import type { BugReportEnvironmentPayload } from '@happier-dev/protocol/bugs/reports/types';

function utf8ByteLength(value: string): number {
  try {
    const encoder = new TextEncoder();
    return encoder.encode(value).byteLength;
  } catch {
    return value.length;
  }
}

export function useBugReportDiagnosticsPreview(input: {
  disabled: boolean;
  includeDiagnostics: boolean;
  selectedKinds: string[];
  collectDiagnosticsArtifacts: () => Promise<{ artifacts: BugReportDiagnosticsArtifact[]; environment: BugReportEnvironmentPayload }>;
}): {
  previewing: boolean;
  previewDisabled: boolean;
  handlePreview: () => Promise<void>;
} {
  const { disabled, includeDiagnostics, selectedKinds, collectDiagnosticsArtifacts } = input;
  const [previewing, setPreviewing] = React.useState(false);
  const focusLifetime = React.useRef<AbortSignal | null>(null);
  useFocusEffect(React.useCallback(() => {
    const focus = new AbortController();
    focusLifetime.current = focus.signal;
    setPreviewing(false);
    return () => focus.abort();
  }, []));
  const previewDisabled = disabled || previewing || !includeDiagnostics || selectedKinds.length === 0;

  const handlePreview = React.useCallback(async () => {
    const focus = focusLifetime.current;
    if (previewDisabled || !focus || focus.aborted) return;

    setPreviewing(true);
    try {
      const collected = await collectDiagnosticsArtifacts();
      if (focus.aborted) return;
      const artifacts: BugReportDiagnosticsPreviewArtifact[] = collected.artifacts.map((artifact) => ({
        filename: artifact.filename,
        sourceKind: artifact.sourceKind,
        contentType: artifact.contentType,
        sizeBytes: utf8ByteLength(String(artifact.content ?? '')),
        content: String(artifact.content ?? ''),
      }));
      const handleExport = async () => {
        try {
          await exportBugReportDiagnosticsBundle({
            environment: collected.environment,
            artifacts: collected.artifacts,
          });
        } catch (error) {
          await Modal.alert(
            t('common.error'),
            bugReportErrorMessage(error, t('bugReports.composer.alerts.previewUnavailableBody')),
          );
        }
      };

      Modal.show({
        component: BugReportDiagnosticsPreviewModal,
        props: {
          artifacts,
          onExport: handleExport,
        },
        chrome: {
          kind: 'card',
          title: t('bugReports.composer.diagnostics.preview.title'),
          testID: 'bug-report-diagnostics-preview-modal',
          dimensions: { size: 'md', width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.92 },
        },
        closeOnBackdrop: true,
      });
    } catch (error) {
      if (focus.aborted || isBugReportDiagnosticsSuperseded(error)) return;
      await Modal.alert(
        t('bugReports.composer.alerts.previewUnavailableTitle'),
        bugReportErrorMessage(error, t('bugReports.composer.alerts.previewUnavailableBody')),
      );
    } finally {
      if (!focus.aborted) setPreviewing(false);
    }
  }, [collectDiagnosticsArtifacts, previewDisabled]);

  return {
    previewing,
    previewDisabled,
    handlePreview,
  };
}
