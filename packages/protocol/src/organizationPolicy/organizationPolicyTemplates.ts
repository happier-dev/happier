import { z } from 'zod';
import { MACOS_ORGANIZATION_POLICY_DOMAIN, MACOS_ORGANIZATION_POLICY_KEY, OrganizationPolicyV4Schema, type OrganizationPolicy } from './organizationPolicyV1.js';
import { OrganizationPolicyDiagnosticSchema } from './organizationPolicyProjection.js';

export const ORGANIZATION_POLICY_TEMPLATE_FORMATS = ['mobileconfig', 'admx', 'adml'] as const;
export const OrganizationPolicyTemplateFormatSchema = z.enum(ORGANIZATION_POLICY_TEMPLATE_FORMATS);
export type OrganizationPolicyTemplateFormat = z.infer<typeof OrganizationPolicyTemplateFormatSchema>;
export const OrganizationPolicyTemplatesResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ready'),
    documents: z.array(z.object({ fileName: z.literal('happier-policy.mobileconfig'), xml: z.string() }).strict()),
  }).strict(),
  z.object({ status: z.literal('invalid'), error: OrganizationPolicyDiagnosticSchema }).strict(),
  z.object({ status: z.literal('unavailable'), reason: z.literal('windows_policy_format_unverified') }).strict(),
]);
export type OrganizationPolicyTemplatesResult = z.infer<typeof OrganizationPolicyTemplatesResultSchema>;

function xmlText(value: string): string {
  return value.replace(/[&<>]/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char] ?? char);
}

function serializeMobileConfig(policy: OrganizationPolicy): string {
  const identifier = `${MACOS_ORGANIZATION_POLICY_DOMAIN}.policy`;
  // JSON encodes control characters. Escape the two additional XML 1.0 exclusions.
  const json = xmlText(JSON.stringify(policy).replace(/\ufffe/gu, '\\ufffe').replace(/\uffff/gu, '\\uffff'));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadVersion</key><integer>1</integer>
  <key>PayloadIdentifier</key><string>${identifier}</string>
  <key>PayloadUUID</key><string>6B2F332E-9A1B-4E2D-9473-AC0F4B6D502A</string>
  <key>PayloadDisplayName</key><string>Happier organization policy</string>
  <key>PayloadScope</key><string>System</string>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadType</key><string>com.apple.ManagedClient.preferences</string>
      <key>PayloadVersion</key><integer>1</integer>
      <key>PayloadIdentifier</key><string>${identifier}.preferences</string>
      <key>PayloadUUID</key><string>CAA89EC2-5B4B-45C0-B17A-36170E1AF87C</string>
      <key>PayloadDisplayName</key><string>Happier managed preferences</string>
      <key>PayloadContent</key>
      <dict>
        <key>${MACOS_ORGANIZATION_POLICY_DOMAIN}</key>
        <dict>
          <key>Forced</key>
          <array>
            <dict>
              <key>mcx_preference_settings</key>
              <dict><key>${MACOS_ORGANIZATION_POLICY_KEY}</key><string>${json}</string></dict>
            </dict>
          </array>
        </dict>
      </dict>
    </dict>
  </array>
</dict>
</plist>
`;
}

export function serializeOrganizationPolicyTemplates(
  policy?: OrganizationPolicy,
  format: OrganizationPolicyTemplateFormat = 'mobileconfig',
): OrganizationPolicyTemplatesResult {
  // Windows artifacts require native editor-to-registry evidence for the deployed representation.
  if (format !== 'mobileconfig') return { status: 'unavailable', reason: 'windows_policy_format_unverified' };
  const document = policy ?? OrganizationPolicyV4Schema.parse({ schemaVersion: 4, organization: 'Example Organization' });
  return { status: 'ready', documents: [{ fileName: 'happier-policy.mobileconfig', xml: serializeMobileConfig(document) }] };
}
