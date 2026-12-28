import { Platform } from 'react-native';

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
            const pageStep = Math.max(step, Math.round(((max - min) * 0.1) / step) * step);
            const next = key === 'ArrowRight' || key === 'ArrowUp' ? current + step
                : key === 'ArrowLeft' || key === 'ArrowDown' ? current - step
                : key === 'PageUp' ? current + pageStep
                : key === 'PageDown' ? current - pageStep
                : key === 'Home' ? min
                : key === 'End' ? max
                : null;
            if (next === null) return;
            event.preventDefault?.();
            onChange(next);
        },
    };
}
