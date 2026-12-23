import { X509Certificate } from "node:crypto";
import { AsnParser } from "@peculiar/asn1-schema";
import { Certificate, GeneralNames, SubjectAlternativeName, type Name } from "@peculiar/asn1-x509";
import { fromBER, OctetString, Utf8String } from "asn1js";
import { ByteSequence, parseItem } from "structured-headers";
import { HOME_CERTIFICATE_HEADER_BY_FORWARDED_FORMAT } from "@happier-dev/protocol/serverConfig/homeSettingsOwnership";

import type { AuthMtlsForwardedFormat } from "@/app/features/catalog/readFeatureEnv";
import type { MtlsIdentityProfile } from "./mtlsIdentity";

const COMMON_NAME = "2.5.4.3";
const SUBJECT_ALT_NAME = "2.5.29.17";
const DIRECTORY_UPN = "1.3.6.1.4.1.311.20.2.3";
const DIRECTORY_SECURITY_EXTENSION = "1.3.6.1.4.1.311.25.2";
const DIRECTORY_OBJECT_SID = "1.3.6.1.4.1.311.25.2.1";

export const certificateHeaderForFormat: Readonly<Record<Exclude<AuthMtlsForwardedFormat, "legacy_headers">, string>> =
    HOME_CERTIFICATE_HEADER_BY_FORWARDED_FORMAT;

function readSingleValue<T>(values: readonly T[], label: string): T | undefined {
    if (values.length > 1) throw new Error(`ambiguous ${label}`);
    return values[0];
}

function commonName(name: Name): string | null {
    return readSingleValue(
        name.flatMap(rdn => rdn.filter(attribute => attribute.type === COMMON_NAME).map(attribute => attribute.value.toString())),
        "common name",
    )?.trim() || null;
}

function readOtherName(names: GeneralNames, oid: string) {
    const value = readSingleValue(names.flatMap(name => name.otherName?.typeId === oid ? [name.otherName.value] : []), oid);
    if (!value) return null;
    const block = fromBER(value);
    if (block.offset !== value.byteLength) throw new Error("malformed otherName");
    return block.result;
}

function readDirectorySid(names: GeneralNames): string | null {
    const value = readOtherName(names, DIRECTORY_OBJECT_SID);
    if (!value) return null;
    if (!(value instanceof OctetString)) throw new Error("malformed directory SID");
    const sid = Buffer.from(value.valueBlock.valueHexView).toString("latin1");
    const fields = sid.split("-");
    // MS-WCCE security extension carries the textual domain account SID in an OctetString.
    if (!/^S-1-5-21-(?:0|[1-9][0-9]{0,9})-(?:0|[1-9][0-9]{0,9})-(?:0|[1-9][0-9]{0,9})-(?:0|[1-9][0-9]{0,9})$/.test(sid)
        || fields.slice(4).some(field => Number(field) > 0xffff_ffff)) {
        throw new Error("malformed directory SID");
    }
    return sid;
}

/** Decode the verified leaf asserted by the gateway. The gateway owns TLS verification. */
export function decodeForwardedCertificate(
    format: Exclude<AuthMtlsForwardedFormat, "legacy_headers">,
    header: string,
): MtlsIdentityProfile | null {
    try {
        let base64: string;
        if (format === "nginx_escaped_pem") {
            const pem = decodeURIComponent(header).trim();
            const match = /^-----BEGIN CERTIFICATE-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END CERTIFICATE-----$/.exec(pem);
            if (!match) return null;
            base64 = match[1]!.replace(/[\r\n]/g, "");
        } else {
            const [item, parameters] = parseItem(header);
            if (!(item instanceof ByteSequence) || parameters.size > 0) return null;
            base64 = item.toBase64();
        }
        const der = Buffer.from(base64, "base64");
        if (der.length === 0 || der.toString("base64") !== base64) return null;
        const leaf = new X509Certificate(der);
        if (!leaf.raw.equals(der)) return null;
        const { tbsCertificate: certificate } = AsnParser.parse(der, Certificate);
        const extensions = certificate.extensions ?? [];
        const san = readSingleValue(extensions.filter(ext => ext.extnID === SUBJECT_ALT_NAME), "subject alternative name");
        const directory = readSingleValue(extensions.filter(ext => ext.extnID === DIRECTORY_SECURITY_EXTENSION), "directory extension");
        const sanNames = san ? AsnParser.parse(san.extnValue.buffer, SubjectAlternativeName) : new SubjectAlternativeName();
        const upn = readOtherName(sanNames, DIRECTORY_UPN);
        if (upn && !(upn instanceof Utf8String)) return null;
        return {
            email: readSingleValue(sanNames.flatMap(name => name.rfc822Name === undefined ? [] : [name.rfc822Name]), "email")?.trim().toLowerCase() || null,
            upn: upn?.getValue().trim().toLowerCase() || null,
            subject: leaf.subject.replaceAll("\n", ",") || null,
            issuer: leaf.issuer.replaceAll("\n", ",") || null,
            subjectCommonName: commonName(certificate.subject),
            issuerCommonName: commonName(certificate.issuer),
            fingerprint: leaf.fingerprint256.replaceAll(":", "").toLowerCase(),
            directorySid: directory ? readDirectorySid(AsnParser.parse(directory.extnValue.buffer, GeneralNames)) : null,
            evidence: "verified_leaf_v1",
        };
    } catch {
        return null;
    }
}
