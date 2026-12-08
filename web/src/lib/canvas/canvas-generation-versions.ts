import { nanoid } from "nanoid";
import type { NodeGenerationContext } from "@/components/canvas/canvas-node-generation";
import { resolveMediaUrl, setMediaBlob } from "@/services/file-storage";
import { resolveImageUrl, uploadImage } from "@/services/image-storage";
import { resolveModelRequestConfig, withLocalProxy, type AiConfig } from "@/stores/use-config-store";
import i18n from "@/i18n";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import type { CanvasGenerationMode, CanvasGenerationVersion, CanvasNodeData, CanvasNodeMetadata, CanvasVersionAsset } from "@/types/canvas";

export type GenerationVersionLink = NonNullable<CanvasNodeMetadata["generationVersion"]>;

export function generationVersionConfig(mode: CanvasGenerationMode, config: AiConfig, count: number): CanvasGenerationVersion["config"] {
    const { model, size, quality, background, reasoningEffort, videoSeconds, vquality, videoMode, videoGenerateAudio, videoWatermark, audioVoice, audioFormat, audioSpeed, audioInstructions } = config;
    const { apiFormat } = resolveModelRequestConfig(config, model);
    const common = { model, apiFormat };
    if (mode === "video") return { ...common, size, videoSeconds, vquality, videoMode, videoGenerateAudio, videoWatermark };
    if (mode === "audio") return { ...common, audioVoice, audioFormat, audioSpeed, audioInstructions };
    if (mode === "text") return { ...common, reasoningEffort, count, systemPrompt: config.systemPrompt };
    return { ...common, size, quality, background, count };
}

export async function snapshotGenerationInputs(context: NodeGenerationContext, mode: CanvasGenerationMode, signal: AbortSignal) {
    const [images, videos, audios] = await Promise.all([
        Promise.all((mode === "audio" ? [] : context.referenceImages).map(async (image) => {
            if (image.storageKey) return image;
            const stored = await uploadImage(image.dataUrl, { signal });
            return { ...image, storageKey: stored.storageKey };
        })),
        Promise.all((mode === "video" ? context.referenceVideos : []).map((video) => freezeMedia(video, "video", signal))),
        Promise.all((mode === "video" ? context.referenceAudios : []).map((audio) => freezeMedia(audio, "audio", signal))),
    ]);
    const prepared = { ...context, referenceImages: images, referenceVideos: videos, referenceAudios: audios };
    return { context: prepared, inputs: describeGenerationInputs(prepared, mode) };
}

export function describeGenerationInputs(context: NodeGenerationContext, mode: CanvasGenerationMode) {
    return context.referenceSlots.flatMap(({ type, index, title, text }): CanvasVersionAsset[] => {
        if (type === "text") return [{ kind: type, name: title, index, text }];
        const media = type === "image" && mode !== "audio" ? context.referenceImages[index - 1]
            : mode === "video" && type === "video" ? context.referenceVideos[index - 1]
            : mode === "video" && type === "audio" ? context.referenceAudios[index - 1] : undefined;
        if (!media) return [];
        const url = "dataUrl" in media ? media.dataUrl : media.url;
        return [{ kind: type, name: title, index, ...mediaLocation(media.storageKey, url) }];
    });
}

async function freezeMedia<T extends ReferenceVideo | ReferenceAudio>(input: T, kind: "video" | "audio", signal: AbortSignal): Promise<T> {
    if (input.storageKey) return input;
    const response = await fetch(withLocalProxy(input.url), { signal });
    if (!response.ok) throw new Error(i18n.t("canvas.versions.referenceReadFailed", { name: input.name }));
    const blob = await response.blob();
    if (!blob.size) throw new Error(i18n.t("canvas.versions.referenceReadFailed", { name: input.name }));
    const storageKey = `${kind}:${nanoid()}`;
    const url = await setMediaBlob(storageKey, blob);
    return { ...input, storageKey, url };
}

function mediaLocation(storageKey?: string, url?: string) {
    return storageKey ? { storageKey } : { url };
}

export function resolveVersionAsset(asset: CanvasVersionAsset) {
    return asset.kind === "image" ? resolveImageUrl(asset.storageKey, asset.url) : resolveMediaUrl(asset.storageKey, asset.url);
}

export function finishGenerationVersion(
    nodes: CanvasNodeData[],
    link: GenerationVersionLink,
    outputId: string,
    status?: CanvasGenerationVersion["status"],
    error?: string,
    imageId?: string,
) {
    const output = nodes.find((node) => node.id === outputId && node.metadata?.generationVersion?.id === link.id && node.metadata.generationVersion.ownerId === link.ownerId);
    const resumable = Boolean(output?.metadata?.videoTaskId && !output.metadata.content);
    const errorDetails = error ?? output?.metadata?.errorDetails;
    return nodes.map((node) => {
        if (node.id !== link.ownerId || !node.metadata?.generationVersions?.some((version) => version.id === link.id)) return node;
        return {
            ...node,
            metadata: {
                ...node.metadata,
                generationVersions: node.metadata.generationVersions.map((version) => {
                    if (version.id !== link.id || !["pending", "paused"].includes(version.status)) return version;
                    const outputs = output && status !== "error" ? captureOutputs(output, version.mode, imageId) : undefined;
                    const failedItem = output?.metadata?.images?.some((item) => item.status === "error") || output?.metadata?.texts?.some((item) => item.status === "error");
                    const nextStatus = resumable ? "paused" : status ?? (outputs?.length ? (failedItem ? "partial" : "success") : "error");
                    return { ...version, status: nextStatus, error: errorDetails, ...(outputs?.length ? { outputs } : {}) };
                }),
            },
        };
    });
}

export function interruptGenerationVersions(nodes: CanvasNodeData[]) {
    const results = new Map(nodes.flatMap((node) => {
        const link = node.metadata?.generationVersion;
        return link ? [[`${link.ownerId}:${link.id}`, node] as const] : [];
    }));
    return nodes.map((node) => {
        const versions = node.metadata?.generationVersions;
        if (!versions?.some((version) => version.status === "pending")) return node;
        const generationVersions = versions.map((version): CanvasGenerationVersion => {
            if (version.status !== "pending") return version;
            const output = results.get(`${node.id}:${version.id}`);
            if (output?.metadata?.videoTaskId && !output.metadata.content) return version;
            const outputs = output && output.metadata?.status !== "loading" ? captureOutputs(output, version.mode) : [];
            if (outputs.length) return { ...version, outputs, status: output?.metadata?.status === "success" ? "success" : "partial" };
            return { ...version, status: "error", error: i18n.t("canvas.generation.interrupted") };
        });
        return { ...node, metadata: { ...node.metadata, generationVersions } };
    });
}

// Result updates leave any prompt or settings edited while the request was running on the node.
export function keepGenerationDraft(current: CanvasNodeMetadata | undefined, result: CanvasNodeMetadata) {
    const draftKeys = ["composerContent", "model", "size", "quality", "background", "count", "textCount", "reasoningEffort", "seconds", "vquality", "generateAudio", "watermark", "videoMode", "audioVoice", "audioFormat", "audioSpeed", "audioInstructions", "globalReferenceNodeIds", "groupId", "interactive", "fontSize", "freeResize"] as const;
    const latest = { ...result };
    for (const key of draftKeys) {
        if (current && (key in result || key in current)) Object.assign(latest, { [key]: current[key] ?? (key === "composerContent" || key === "fontSize" ? result[key] : undefined) });
    }
    return { ...latest, generationVersions: current?.generationVersions };
}

function captureOutputs(node: CanvasNodeData, mode: CanvasGenerationMode, imageId?: string): CanvasVersionAsset[] {
    const meta = node.metadata;
    if (mode === "image" && meta?.images?.length) {
        return meta.images.flatMap((image, index) => image.status === "success" && image.content && (!imageId || image.id === imageId)
            ? [{ kind: mode, name: node.title, index: index + 1, ...mediaLocation(image.storageKey, image.content) }]
            : []);
    }
    if (mode === "text" && meta?.texts?.length) {
        return meta.texts.flatMap((text, index) => text.status === "success" && text.content
            ? [{ kind: mode, name: node.title, index: index + 1, text: text.content }]
            : []);
    }
    if (!meta?.content) return [];
    return [{ kind: mode, name: node.title, ...(mode === "text" ? { text: meta.content } : mediaLocation(meta.storageKey, meta.content)) }];
}
