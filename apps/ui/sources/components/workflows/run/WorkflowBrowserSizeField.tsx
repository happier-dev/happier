import { browserViewportEmulationForSizeV1, type BrowserViewportEmulationV1 } from '@happier-dev/protocol/browser/input/v1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readWorkflowBrowserSizeV1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { HappierInputField } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { browserSizeId, describeBrowserSize, NAMED_BROWSER_SIZES } from '@/components/browser/browserSizePresentation';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { t } from '@/text';

import { showAnotherBrowserSizeSheet } from '../suite/AnotherBrowserSizeSheet';

/** One test's browser size, chosen from the sizes a suite offers. `value` is the size in use, its default included. */
export function WorkflowBrowserSizeField(props: Readonly<{
    value: JsonValue | undefined;
    onChange: (value: BrowserViewportEmulationV1) => void;
    disabled?: boolean;
    testID: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const selectTheme = usePluginUiTheme(theme);
    const { onChange } = props;
    const size = readWorkflowBrowserSizeV1(props.value);
    const selected = size === undefined ? undefined : browserSizeId(size);
    const sizes = size === undefined || NAMED_BROWSER_SIZES.some((named) => browserSizeId(named) === selected) ? NAMED_BROWSER_SIZES : [...NAMED_BROWSER_SIZES, size];
    return (
        <HappierInputField<string> frame="none" field={{ path: 'browserSize', title: t('workflowSuites.sizes.size'), widget: 'select' }} value={selected} selection={selected}
            options={sizes.map((entry) => {
                const { name, width } = describeBrowserSize(entry);
                return { value: browserSizeId(entry), label: name, ...(width === null ? {} : { description: width }) };
            })}
            onChange={(next) => {
                const chosen = sizes.find((entry) => browserSizeId(entry) === next);
                if (chosen !== undefined) onChange(browserViewportEmulationForSizeV1(chosen));
            }}
            choiceFooterAction={{ label: t('workflowSuites.sizes.another'), testID: `${props.testID}-another`, onPress: () => showAnotherBrowserSizeSheet({
                testID: `${props.testID}-another-size`, onUse: (chosen) => { onChange(browserViewportEmulationForSizeV1(chosen)); return null; },
            }) }}
            theme={selectTheme} disabled={props.disabled} testID={props.testID} />
    );
}
