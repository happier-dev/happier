export function buildAcpModelPickerMetadata(parameterizedModelPicker: boolean | undefined) {
  return typeof parameterizedModelPicker === 'boolean' ? { parameterizedModelPicker } : undefined;
}
