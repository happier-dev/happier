import * as React from 'react';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';
import { ProjectScriptsBody } from './ProjectScriptsBody';

type Props = Readonly<{ workspace: WorkspaceAddressV1; runLastScript: boolean }>;

/** Keeps the ordinary review, placement, live rows and output beside the invocation. */
function ProjectScriptPicker(props: Props & CustomModalInjectedProps) {
  return <ProjectScriptsBody workspace={props.workspace} presentation="page"
    runLastScript={props.runLastScript} testID="project-script-picker" />;
}

export function openProjectScriptPicker(workspace: WorkspaceAddressV1, runLastScript = false) {
  Modal.show({ component: ProjectScriptPicker, props: { workspace, runLastScript }, chrome: {
    kind: 'card', material: 'solid', title: t(runLastScript ? 'settingsKeyboard.runLastScript' : 'settingsKeyboard.runScript'),
    subtitle: workspace.rootPath, subtitleLines: 1, testID: 'project-script-picker-modal',
    scrollHost: 'bounded', bodyScroll: 'auto', phonePresentation: 'sheet',
    dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, size: 'lg' },
  } });
}
