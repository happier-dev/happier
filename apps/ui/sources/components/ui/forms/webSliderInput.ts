import { Platform } from 'react-native';

import { stepSliderValue } from './sliderValues';

export function webSliderInput({
    min, max, step, disabled, getValue, onChange,
}: Readonly<{
    min: number;
    max: number;
    step: number;
    disabled?: boolean;
    getValue: () => number;
    onChange: (value: number) => void;
}>) {
    if (Platform.OS !== 'web') return {};
    return {
        focusable: !disabled,
        'aria-valuemin': min,
        'aria-valuemax': max,
        onKeyDown: (event: { key?: string; nativeEvent?: { key?: string }; preventDefault?: () => void }) => {
            if (disabled) return;
            const key = event.nativeEvent?.key ?? event.key;
            const current = getValue();
            // Page Up/Down move a tenth of the range, at least one step.
            const pageSteps = Math.max(1, Math.round(((max - min) * 0.1) / step));
            const steps = key === 'ArrowRight' || key === 'ArrowUp' ? 1
                : key === 'ArrowLeft' || key === 'ArrowDown' ? -1
                : key === 'PageUp' ? pageSteps
                : key === 'PageDown' ? -pageSteps
                : null;
            const next = steps !== null ? stepSliderValue(current, min, max, step, steps)
                : key === 'Home' ? min
                : key === 'End' ? max
                : null;
            if (next === null) return;
            event.preventDefault?.();
            onChange(next);
        },
    };
}
