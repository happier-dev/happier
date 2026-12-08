import type { PlansConfigV1 } from "@happier-dev/protocol";

type SupporterInterval = keyof NonNullable<NonNullable<PlansConfigV1["supporter"]>["polarProductIds"]>;

export function resolvePolarSupporterProduct(supporter: PlansConfigV1["supporter"] | undefined, interval: SupporterInterval) {
    return { productId: supporter?.polarProductIds?.[interval], minimumMinor: supporter?.minimumMinor };
}
