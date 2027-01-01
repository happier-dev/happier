import * as React from 'react';
import { readPluginActionFailureAuthorPayload } from '@happier-dev/plugin-sdk/actions';
import { presentActionFailure, type PluginUiActionFailurePresentationV1 } from '@happier-dev/plugin-sdk/ui';
import { Banner, ErrorState, Stack, Text, TechnicalDetailsDisclosure, usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { ProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';

/** One presentation and technical-reference owner for Triage read and write failures. */
export function ActionFailureDetails({ code, message, details, requestId, detail, phase, effectAttempted, showReason = true, title, reasonBannerFallback, inline }: Readonly<{
  code?: string; message?: string; details?: ProtocolJsonValue; requestId?: string; detail?: string; phase?: string; effectAttempted?: boolean; showReason?: boolean; title?: string; reasonBannerFallback?: string;
  /** `withReason` keeps the caller's own sentence and adds the host's reason to it; without it the reason stands alone. */
  inline?: Readonly<{
    fallback: string;
    withReason?: (reason: string) => string;
    diagnostics?: readonly string[];
    action?: React.ReactNode;
    retry?: Pick<React.ComponentProps<typeof ErrorState>, 'onRetry' | 'retryLabel'>;
    state?: Pick<React.ComponentProps<typeof ErrorState>, 'title' | 'layout' | 'testID'>;
  }>;
}>) {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const [presented, setPresented] = React.useState<Readonly<{
    code: string; message?: string; details?: ProtocolJsonValue; requestId?: string;
    value: PluginUiActionFailurePresentationV1;
  }> | null>(null);
  React.useEffect(() => {
    if (code === undefined) return;
    let active = true;
    const authored = readPluginActionFailureAuthorPayload(details);
    void presentActionFailure(host, { ok: false, errorCode: code,
      ...(message === undefined ? {} : { error: message, message }),
      ...(authored.remediation === undefined ? {} : { remediation: authored.remediation }),
      ...(authored.failureCause === undefined ? {} : { failureCause: authored.failureCause }),
      ...(authored.details === undefined ? {} : { details: authored.details }),
      ...(requestId === undefined ? {} : { requestId }),
    }).then(value => { if (active) setPresented({ code, message, details, requestId, value }); }, () => {
      // Presentation failure keeps the producer's message and correlation visible below.
    });
    return () => { active = false; };
  }, [host, code, message, details, requestId]);
  const presentation = presented != null && presented.code === code && presented.message === message
    && presented.details === details && presented.requestId === requestId ? presented.value : null;
  const lines = [
    ...(code === undefined ? [] : [{ key: 'code', label: text('plugins.triage.sourceFailure.code', 'Code'), value: code }]),
    ...(requestId === undefined ? [] : [{ key: 'requestId', label: text('plugins.triage.sourceFailure.requestId', 'Request ID'), value: requestId }]),
    ...(phase === undefined ? [] : [{ key: 'phase', label: text('plugins.triage.sourceFailure.phase', 'Phase'), value: phase }]),
    ...(effectAttempted === undefined ? [] : [{ key: 'effectAttempted', label: text('plugins.triage.sourceFailure.effectAttempted', 'Effect attempted'), value: String(effectAttempted) }]),
    ...(detail === undefined ? [] : [{ key: 'detail', label: text('plugins.triage.sourceFailure.reason', 'Reason'), value: detail }]),
  ];
  for (const line of presentation?.technicalDetails ?? []) {
    if (!lines.some(existing => existing.key === line.key)) lines.push(line);
  }
  const reason = presentation?.reason;
  const genericReason = text('happier.plugin-ui.state.error', 'Something went wrong');
  const specific = (value: string | null | undefined) =>
    value == null || value.trim() === '' || value === code || value === genericReason ? undefined : value;
  const specificReason = specific(reason);
  if (inline !== undefined) {
    const summary = !showReason || specificReason === undefined ? inline.fallback : inline.withReason?.(specificReason) ?? specificReason;
    return <ErrorState layout="line" {...inline.state} {...inline.retry} kind="unavailable" title={inline.state?.title ?? summary}
      description={inline.state?.title === undefined ? undefined : summary}
      details={[...new Set([
        ...(!showReason && specificReason !== undefined ? [specificReason] : []),
        ...lines.map(line => line.value), ...(inline.diagnostics ?? []),
      ])].join('\n') || undefined}
      action={inline.action} />;
  }
  const diagnostic = !showReason && reasonBannerFallback === undefined ? specific(message) : undefined;
  if (diagnostic !== undefined && !lines.some(line => line.value === diagnostic)) {
    lines.push({ key: 'message', label: text('plugins.triage.sourceFailure.reason', 'Reason'), value: diagnostic });
  }
  return <Stack gap="small">
    {reasonBannerFallback !== undefined
      ? <Banner tone="warning" title={specificReason ?? specific(message) ?? reasonBannerFallback} />
      : !showReason || (message === undefined && presentation === null) ? null : <Text>{specificReason ?? specific(message) ?? reason ?? message}</Text>}
    {presentation?.nextStep == null ? null : <Text>{presentation.nextStep}</Text>}
    <TechnicalDetailsDisclosure title={title ?? text('plugins.triage.surface.detail.tab.details', 'Details')} lines={lines} />
  </Stack>;
}
