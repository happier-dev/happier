import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { DEMO_UNAVAILABLE } from '@/sync/runtime/demoUnavailable';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

/** Where "Get Happier" leads: the product site, opened through the canonical `links.openExternal` Action. */
export const GET_HAPPIER_URL = 'https://happier.dev';

/**
 * The demo's one install step, shared by its chrome, its notice and every unavailable surface. The
 * Action front door loads on press, so the shared state card does not pull the executor graph in.
 */
export function openGetHappier(): Promise<boolean> {
  const opened = import('@/utils/url/requestOpenExternalUrl').then(({ requestOpenExternalUrl }) =>
    requestOpenExternalUrl(GET_HAPPIER_URL));
  fireAndForget(opened, { tag: 'demo.getHappier' });
  return opened;
}

/**
 * The one presentation of the demo's typed cause (`demo_unavailable`): a calm notice that says the
 * operation is not in the demo and offers Get Happier, instead of an error alert. The demo cause only
 * exists in the demo build, so a normal app never reaches it.
 */
export function presentDemoUnavailableNotice(): void {
  publishPresentationNotice({
    key: DEMO_UNAVAILABLE,
    message: t('common.demo.notInDemo'),
    severity: 'info',
    action: { label: t('common.demo.getHappier'), run: openGetHappier },
  });
}

type DemoUnavailableSurfaceCopy = Readonly<{
  kind: 'unavailable';
  /** A calm glyph for "this needs your own machine"; a demo boundary is not a failure, so no failed scene. */
  iconName: 'laptop';
  title: string;
  reason: string;
  action: Readonly<{ label: string; onPress: () => void }>;
}>;

/**
 * A surface whose cause is the demo's (`diagnosticCode === 'demo_unavailable'`) presents the same
 * words and next step wherever it appears; `SurfaceStateCard` applies this, so no surface repeats it.
 */
export function readDemoUnavailableSurfaceCopy(
  diagnosticCode: string | null | undefined,
): DemoUnavailableSurfaceCopy | null {
  if (diagnosticCode !== DEMO_UNAVAILABLE) return null;
  return {
    kind: 'unavailable',
    iconName: 'laptop',
    title: t('common.demo.notInDemo'),
    reason: t('common.demo.notInDemoReason'),
    action: { label: t('common.demo.getHappier'), onPress: openGetHappier },
  };
}
