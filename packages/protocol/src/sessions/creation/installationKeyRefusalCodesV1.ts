export const INSTALLATION_KEY_REFUSAL_CODES_V1 = ['installation_key_unbound', 'installation_key_mismatch'] as const;
export function isInstallationKeyRefusalV1(code: string): code is typeof INSTALLATION_KEY_REFUSAL_CODES_V1[number] {
  return INSTALLATION_KEY_REFUSAL_CODES_V1.some(refusal => refusal === code);
}
