import { createReanimatedColorPickerMock } from './reanimatedColorPicker';

const picker = createReanimatedColorPickerMock();

export default picker.default;
export const { Panel1, HueSlider, OpacitySlider, Swatches } = picker;
