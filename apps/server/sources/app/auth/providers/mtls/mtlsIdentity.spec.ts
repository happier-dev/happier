import { X509Certificate } from "node:crypto";
import { personCertificatePem } from "./person-certificate.fixture";
import { describe, expect, it } from "vitest";
import { Socket } from 'node:net';

import {
    ACCOUNT_IDENTITY_PROVIDER_LOGIN_MAX_CODE_UNITS,
    ACCOUNT_IDENTITY_PROVIDER_USER_ID_MAX_CODE_UNITS,
} from "@/app/auth/providers/accountIdentityBounds";
import { readMtlsRequestEvidence } from "@/app/auth/providers/mtls/mtlsIdentity";
import { hasDedicatedCertificateGateways, resolveApiTrustProxy } from "@/app/api/utils/apiProxyTrust";
import { admitCertificateGatewayRequest, admitIrohIngressSocket } from "@/app/net/requestIngress";

// An ordinary accepted socket boundary; no network connection or file descriptor is opened.
function acceptedRequest(remoteAddress: string, proxySelection: string, transport: "http" | "iroh" = "http") {
    const socket = new Socket();
    Object.defineProperty(socket, "remoteAddress", { value: remoteAddress });
    if (transport === "iroh") admitIrohIngressSocket(socket);
    const request = { socket };
    const env = { HAPPIER_SERVER_TRUST_PROXY: proxySelection };
    const trust = resolveApiTrustProxy(env);
    if (typeof trust === "function" && hasDedicatedCertificateGateways(env)) admitCertificateGatewayRequest(request, trust);
    return request;
}
const request = acceptedRequest("192.0.2.10", "192.0.2.10");

describe("readMtlsRequestEvidence", () => {
    it("reads gateway provenance and certificate policy once for recognized evidence", () => {
        const admitted = acceptedRequest("192.0.2.10", "192.0.2.10");
        const { socket } = admitted;
        let peerReads = 0;
        Object.defineProperty(admitted, "socket", { get() { peerReads++; return socket; } });
        let sourceReads = 0;
        const env: NodeJS.ProcessEnv = {
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            get HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE() { sourceReads++; return "san_email"; },
        };

        const evidence = readMtlsRequestEvidence({
            request: admitted,
            env,
            headers: { "x-happier-client-cert-email": "alice@example.com" },
        });

        expect(evidence).toMatchObject({ status: "recognized", identity: { providerUserId: "alice@example.com" } });
        expect({ peerReads, sourceReads }).toEqual({ peerReads: 1, sourceReads: 1 });
    });
});

function readEvidenceIdentity(input: Parameters<typeof readMtlsRequestEvidence>[0]) {
    const evidence = readMtlsRequestEvidence(input);
    return evidence.status === "recognized" ? evidence.identity : null;
}

describe("readMtlsRequestEvidence", () => {
    it("returns null when forwarded headers are not trusted", () => {
        const identity = readEvidenceIdentity({
            request,
            env: {
                HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "0",
            } as any,
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
            },
        });

        expect(identity).toBeNull();
    });

    it("requires the actual ingress peer to be a configured certificate gateway", () => {
        function resolveForPeer(remoteAddress: string, trustedGateways: string, transport: "http" | "iroh" = "http") {
            return readEvidenceIdentity({
                request: acceptedRequest(remoteAddress, trustedGateways, transport),
                env: {
                    HAPPIER_SERVER_TRUST_PROXY: trustedGateways,
                    HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
                },
                headers: { "x-happier-client-cert-email": "alice@example.com" },
            });
        }

        expect(resolveForPeer("192.0.2.10", "192.0.2.10")?.providerUserId).toBe("alice@example.com");
        expect(resolveForPeer("192.0.2.11", "192.0.2.10")).toBeNull();
        expect(resolveForPeer("192.0.2.10", "true")).toBeNull();
        expect(resolveForPeer("192.0.2.10", "192.0.2.0/24")).toBeNull();
        expect(resolveForPeer("192.0.2.10", "192.0.2.10", "iroh")).toBeNull();
    });

    it.each(["nginx_escaped_pem", "rfc9440_client_cert", "unexpected"])(
        "refuses legacy identity headers when the deployment specifies %s",
        (format) => {
            const env = {
                HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
                HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT: format,
            };
            const input = { request, env, headers: { "x-happier-client-cert-email": "alice@example.com" } };
            expect(readEvidenceIdentity(input)).toBeNull();
            expect(readEvidenceIdentity({
                ...input, env: { ...env, HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT: "legacy_headers" },
            })?.providerUserId).toBe("alice@example.com");
        },
    );

    it("refuses legacy identity headers when the deployment requests Directory ID", () => {
        expect(readEvidenceIdentity({
            request,
            env: {
                HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
                HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "ad_sid",
            },
            headers: { "x-happier-client-cert-email": "alice@example.com" },
        })).toBeNull();
    });

    describe("verified gateway certificate formats", () => {
        const pem = personCertificatePem;
        const der = new X509Certificate(pem).raw.toString("base64");
        const resolve = (format: string, headers: Record<string, unknown>) => readEvidenceIdentity({
            request,
            env: {
                HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
                HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "ad_sid",
                HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT: format,
            },
            headers,
        });

        it.each([
            { format: "nginx_escaped_pem", header: { "x-happier-client-cert": encodeURIComponent(pem) } },
            { format: "rfc9440_client_cert", header: { "client-cert": `:${der}:` } },
        ])("derives the Directory ID and profile from a $format leaf", ({ format, header }) => {
            expect(resolve(format, { ...header, "x-happier-client-cert-email": "other@example.com" })).toMatchObject({
                providerUserId: "S-1-5-21-10-20-30-1100",
                providerLogin: null,
                profile: { email: "operator@example.com", upn: "alice@directory.example.com", subjectCommonName: "Alice Example" },
            });
        });

        it("refuses the Traefik comma-separated chain and other non-leaf encodings", () => {
            // Traefik passTLSClientCert forwards comma-separated base64 DER entries in its own header.
            const traefikChain = `${der},${der}`;
            expect(resolve("rfc9440_client_cert", { "x-forwarded-tls-client-cert": traefikChain })).toBeNull();
            expect(resolve("rfc9440_client_cert", { "client-cert": traefikChain })).toBeNull();
            expect(resolve("nginx_escaped_pem", { "x-happier-client-cert": traefikChain })).toBeNull();
            expect(resolve("rfc9440_client_cert", { "client-cert": `:${der}:, :${der}:` })).toBeNull();
            expect(resolve("nginx_escaped_pem", { "x-happier-client-cert": encodeURIComponent(pem + pem) })).toBeNull();
            expect(resolve("nginx_escaped_pem", { "client-cert": `:${der}:` })).toBeNull();
            expect(resolve("rfc9440_client_cert", { "client-cert": `:${der}:;chain` })).toBeNull();
        });
    });

    it("normalizes SAN email/UPN to lowercase and includes issuer in the profile", () => {
        const identity = readEvidenceIdentity({
            request,
            env: {
                HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
                HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
                HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
                HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_UPN_HEADER: "x-happier-client-cert-upn",
                HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: "x-happier-client-cert-issuer",
            } as any,
            headers: {
                "x-happier-client-cert-email": " Alice@Example.com ",
                "x-happier-client-cert-upn": " ALICE@EXAMPLE.COM ",
                "x-happier-client-cert-issuer": " CN=Example Root CA ",
            },
        });

        expect(identity).toEqual({
            providerUserId: "alice@example.com",
            providerLogin: "alice@example.com",
            profile: {
                email: "alice@example.com",
                upn: "alice@example.com",
                subject: null,
                fingerprint: null,
                issuer: "CN=Example Root CA",
            },
        });
    });

    it("extracts CN from the subject when identitySource=subject_cn", () => {
        const identity = readEvidenceIdentity({
            request,
            env: {
                HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
                HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "subject_cn",
                HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_SUBJECT_HEADER: "x-happier-client-cert-subject",
            } as any,
            headers: {
                "x-happier-client-cert-subject": "CN=Alice Example,OU=Users,O=Example Corp",
            },
        });

        expect(identity?.providerUserId).toBe("Alice Example");
        expect(identity?.profile.subject).toBe("CN=Alice Example,OU=Users,O=Example Corp");
    });

    it("rejects a forwarded subject beyond the shared AccountIdentity semantic bound", () => {
        const env = {
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "subject_cn",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_SUBJECT_HEADER: "x-happier-client-cert-subject",
        } as any;
        const resolve = (commonName: string) => readEvidenceIdentity({
            request,
            env,
            headers: { "x-happier-client-cert-subject": `CN=${commonName},OU=Users` },
        });

        const atBound = "a".repeat(ACCOUNT_IDENTITY_PROVIDER_USER_ID_MAX_CODE_UNITS);
        expect(resolve(atBound)?.providerUserId).toBe(atBound);
        // Two distinct certificate subjects must never collapse into one stored
        // provider subject, so an over-long value is refused rather than passed
        // to a column that would reject or silently truncate it.
        expect(resolve(`${atBound}b`)).toBeNull();
        expect(resolve(`${atBound}c`)).toBeNull();
    });

    it("rejects a forwarded SAN email beyond the shared login bound", () => {
        const env = {
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
        } as any;
        const resolve = (email: string) => readEvidenceIdentity({
            request,
            env,
            headers: { "x-happier-client-cert-email": email },
        });

        const domain = "@example.com";
        const local = "a".repeat(ACCOUNT_IDENTITY_PROVIDER_LOGIN_MAX_CODE_UNITS - domain.length);
        expect(resolve(`${local}${domain}`)?.providerLogin).toBe(`${local}${domain}`);
        // `san_email` publishes the same value as providerLogin, so the narrower
        // login bound decides admission for this identity source.
        expect(resolve(`a${local}${domain}`)).toBeNull();
    });
});

