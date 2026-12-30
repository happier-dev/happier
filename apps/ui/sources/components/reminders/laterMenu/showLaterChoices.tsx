import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Modal } from '@/modal';

import { laterTitle } from './buildLaterMenuItem';
import { bindLaterWriter, useLaterMenuChoices, type LaterChoices } from './useLaterMenu';

function LaterChoicesCard(props: Readonly<{
    choices: LaterChoices;
    binding: ReturnType<typeof bindLaterWriter>;
    signal: AbortSignal;
    onDone: () => void;
    onClose: () => void;
}>) {
    const { theme } = useUnistyles();
    const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
    const { item, select } = useLaterMenuChoices({ ...props.choices, iconColor: theme.colors.text.secondary }, true);
    const [busy, setBusy] = React.useState(false);
    const writing = React.useRef(false);
    const rows = (item?.submenu.items ?? []).map(({ icon, ...row }) => ({ ...row, leading: icon }));
    return <HappierRadioChoiceList
        presentation="rows"
        theme={pluginTheme}
        testIDPrefix="later-choices"
        accessibilityLabel={laterTitle(props.choices.wording)}
        options={rows}
        value={rows.find(row => row.checked)?.id ?? null}
        disabled={busy}
        onChange={async id => {
            if (writing.current || props.signal.aborted || !props.binding.lifetime.isCurrent()) return;
            writing.current = true;
            setBusy(true);
            try {
                if (await select(id, props.binding.writer, props.signal) && !props.signal.aborted) {
                    props.onDone();
                    props.onClose();
                }
            } finally {
                writing.current = false;
                if (!props.signal.aborted) setBusy(false);
            }
        }}
    />;
}

export function showLaterChoices(choices: LaterChoices): Promise<boolean> {
    if (!choices.canSchedule && !choices.canClear) return Promise.resolve(false);
    const binding = bindLaterWriter(choices.bind);
    const controller = new AbortController();
    return new Promise(resolve => {
        let retirement: ReturnType<typeof binding.lifetime.onRetire> | undefined;
        const finish = (written: boolean) => {
            if (controller.signal.aborted) return;
            retirement?.dispose();
            controller.abort();
            resolve(written);
        };
        const modalId = Modal.show({
            component: LaterChoicesCard,
            props: {
                choices, binding, signal: controller.signal,
                onDone: () => finish(true),
            },
            onRequestClose: () => finish(false),
            onHostUnmount: () => finish(false),
            chrome: {
                kind: 'card',
                title: laterTitle(choices.wording),
                testID: 'later-choices-modal',
                dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.default, maxHeightRatio: 0.86, size: 'md' },
            },
            closeOnBackdrop: true,
        });
        if (!modalId) { finish(false); return; }
        retirement = binding.lifetime.onRetire(() => {
            finish(false);
            Modal.hide(modalId);
        });
    });
}
