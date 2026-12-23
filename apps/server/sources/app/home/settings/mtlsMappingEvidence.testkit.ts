import { X509Certificate } from "node:crypto";

import { decodeForwardedCertificate } from "@/app/auth/providers/mtls/decodeForwardedCertificate";
import { personCertificatePem, replacementPersonCertificatePem } from "@/app/auth/providers/mtls/person-certificate.fixture";

export const mappingCertificateFormat = "rfc9440_client_cert";

function readCertificateProfile(pem: string) {
    const leaf = new X509Certificate(pem).raw.toString("base64");
    const profile = decodeForwardedCertificate(mappingCertificateFormat, `:${leaf}:`);
    if (!profile?.email || !profile.upn || !profile.directorySid) {
        throw new Error("The mapping certificate must carry an email, UPN and Directory ID");
    }
    return { ...profile, email: profile.email, upn: profile.upn, directorySid: profile.directorySid };
}

export function readMappingCertificateProfiles() {
    return {
        original: readCertificateProfile(personCertificatePem),
        replacement: readCertificateProfile(replacementPersonCertificatePem),
    };
}
