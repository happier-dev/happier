import type sharp from "sharp";

type SharpFactory = typeof sharp;

let sharpPromise: Promise<SharpFactory> | null = null;

export async function loadSharp(): Promise<SharpFactory> {
    if (!sharpPromise) {
        sharpPromise = import("sharp")
            .then((mod) => mod.default)
            .catch((error) => {
                sharpPromise = null;
                throw error;
            });
    }
    return await sharpPromise;
}
