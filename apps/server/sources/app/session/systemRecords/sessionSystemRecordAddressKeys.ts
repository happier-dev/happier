import { createHash } from "node:crypto";

const NAMESPACE_DOMAIN = "happier.session-system-record.namespace.v1";
const RECORD_DOMAIN = "happier.session-system-record.record.v1";
const NAMESPACE_DOMAIN_PREFIX = Buffer.from(`${NAMESPACE_DOMAIN}\0`, "utf8");
const RECORD_DOMAIN_PREFIX = Buffer.from(`${RECORD_DOMAIN}\0`, "utf8");

export type PersistedSessionSystemRecordAddress = Readonly<{
    ownerKind: "host" | "plugin";
    pluginId: string | null;
    namespace: string;
    localId: string;
}>;

function encodeCommonFields(ownerKind: string, pluginId: string, namespace: string): Buffer {
    const ownerKindLen = Buffer.byteLength(ownerKind, "utf8");
    const pluginIdLen = Buffer.byteLength(pluginId, "utf8");
    const namespaceLen = Buffer.byteLength(namespace, "utf8");
    const buf = Buffer.allocUnsafe(12 + ownerKindLen + pluginIdLen + namespaceLen);
    let offset = 0;
    buf.writeUInt32BE(ownerKindLen, offset);
    offset += 4;
    buf.write(ownerKind, offset, ownerKindLen, "utf8");
    offset += ownerKindLen;
    buf.writeUInt32BE(pluginIdLen, offset);
    offset += 4;
    if (pluginIdLen > 0) {
        buf.write(pluginId, offset, pluginIdLen, "utf8");
        offset += pluginIdLen;
    }
    buf.writeUInt32BE(namespaceLen, offset);
    offset += 4;
    if (namespaceLen > 0) {
        buf.write(namespace, offset, namespaceLen, "utf8");
    }
    return buf;
}

function encodeLengthPrefixedField(field: string): Buffer {
    const byteLen = Buffer.byteLength(field, "utf8");
    const buf = Buffer.allocUnsafe(4 + byteLen);
    buf.writeUInt32BE(byteLen, 0);
    if (byteLen > 0) {
        buf.write(field, 4, byteLen, "utf8");
    }
    return buf;
}

function digestIntoStandalone32Bytes(hash: ReturnType<typeof createHash>): Uint8Array<ArrayBuffer> {
    const output = new Uint8Array(new ArrayBuffer(32));
    output.set(hash.digest());
    return output;
}

export function deriveSessionSystemRecordAddressKeys(address: PersistedSessionSystemRecordAddress): Readonly<{
    namespaceAddressKey: Uint8Array<ArrayBuffer>;
    recordAddressKey: Uint8Array<ArrayBuffer>;
}> {
    const common = encodeCommonFields(address.ownerKind, address.pluginId ?? "", address.namespace);
    const namespaceHash = createHash("sha256");
    namespaceHash.update(NAMESPACE_DOMAIN_PREFIX);
    namespaceHash.update(common);

    const recordHash = createHash("sha256");
    recordHash.update(RECORD_DOMAIN_PREFIX);
    recordHash.update(common);
    recordHash.update(encodeLengthPrefixedField(address.localId));

    return {
        namespaceAddressKey: digestIntoStandalone32Bytes(namespaceHash),
        recordAddressKey: digestIntoStandalone32Bytes(recordHash),
    };
}

export function sessionSystemRecordRawAddressEquals(
    left: PersistedSessionSystemRecordAddress,
    right: PersistedSessionSystemRecordAddress,
): boolean {
    return left.ownerKind === right.ownerKind
        && left.pluginId === right.pluginId
        && left.namespace === right.namespace
        && left.localId === right.localId;
}
