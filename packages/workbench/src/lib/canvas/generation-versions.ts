import { nanoid } from "nanoid";
import type { CanvasNodeData, CanvasGenerationMode, GenerationVersion, VersionAsset } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { AiConfig } from "@workbench/stores/use-config-store";
import type { NodeGenerationContext } from "@workbench/components/canvas/canvas-node-generation";

function media(kind: VersionAsset["kind"], name: string, storageKey?: string, url?: string): VersionAsset {
    return storageKey ? { kind, name, storageKey } : { kind, name, url };
}

export function beginVersion(owner: CanvasNodeData, outputId: string, mode: CanvasGenerationMode, config: AiConfig, prompt: string, submitted: string,
    context: Pick<NodeGenerationContext, "referenceImages" | "referenceVideos" | "referenceAudios" | "texts">, count: number, slotId?: string) {
    const inputs: VersionAsset[] = context.texts.map(item => ({ kind: "text", ...item }));
    if (mode !== "audio") inputs.push(...context.referenceImages.map(item => media("image", item.name, item.storageKey, item.url || item.dataUrl)));
    if (mode === "video") {
        inputs.push(...context.referenceVideos.map(item => media("video", item.name, item.storageKey, item.url)));
        inputs.push(...context.referenceAudios.map(item => media("audio", item.name, item.storageKey, item.url)));
    }
    const settings: GenerationVersion["settings"] = { 模型: config.model, 数量: count };
    if (mode === "image") Object.assign(settings, { 尺寸: config.size, 质量: config.quality, 背景: config.background || "默认" });
    if (mode === "video") Object.assign(settings, { 尺寸: config.size, 分辨率: config.vquality, 秒数: config.videoSeconds, 模式: config.videoMode, 音频: config.videoGenerateAudio, 水印: config.videoWatermark });
    if (mode === "audio") Object.assign(settings, { 音色: config.audioVoice, 格式: config.audioFormat, 语速: config.audioSpeed, 指令: config.audioInstructions });
    if (mode === "text") Object.assign(settings, { 思考强度: config.reasoningEffort, 系统提示词: config.systemPrompt });
    for (const key of Object.keys(settings)) if (settings[key] == null || settings[key] === "") delete settings[key];
    const id = nanoid();
    const version: GenerationVersion = { id, outputId, mode, slotId, prompt, submitted, inputs, settings, createdAt: new Date().toISOString(), status: "pending", outputs: [] };
    return { generationVersion: { ownerId: owner.id, id }, generationVersions: [...(owner.metadata?.generationVersions ?? []), version] };
}

// 在结果写入的同一事务内归档，恢复任务也走这条路径。只保存媒体引用，不复制节点或渠道配置。
export function settleVersions(nodes: CanvasNodeData[]) {
    let byId: Map<string, CanvasNodeData> | undefined;
    let result = nodes;
    nodes.forEach((owner, index) => {
        const versions = owner.metadata?.generationVersions;
        if (!versions?.length) return;
        let updated = versions;
        versions.forEach((v, i) => {
            if (v.status !== "pending" && v.status !== "paused") return;
            byId ??= new Map(nodes.map(node => [node.id, node]));
            const output = byId.get(v.outputId);
            const meta = output?.metadata;
            const linked = meta?.generationVersion?.id === v.id && meta.generationVersion.ownerId === owner.id;
            if (linked && meta.status === "loading") return;
            const outputs: VersionAsset[] = [];
            let status: GenerationVersion["status"] = "error";
            let error = linked ? meta.errorDetails : "结果节点已移除或替换";
            if (linked && output) {
                if (meta.webVideoTask || meta.tasks?.length) status = "paused";
                else if (meta.status === "idle") status = "stopped";
                else if (meta.status === "success") {
                    if (v.mode === "image" && meta.images?.length) {
                        for (const image of meta.images) {
                            if (v.slotId && v.slotId !== image.id) continue;
                            if (image.status === "success" && (image.storageKey || image.content)) outputs.push(media("image", output.title, image.storageKey, image.content));
                            else error ??= image.errorDetails;
                        }
                    } else if (v.mode === "text") {
                        const texts = meta.texts?.length ? meta.texts : [meta];
                        for (const text of texts) if (text.status === "success" && text.content) outputs.push({ kind: "text", name: output.title, text: text.content });
                    } else if (meta.storageKey || meta.content) outputs.push(media(v.mode, output.title, meta.storageKey, meta.content));
                    if (outputs.length) status = outputs.length < Number(v.settings.数量) ? "partial" : "success";
                }
            }
            if (status === v.status && error === v.error) return;
            if (updated === versions) updated = versions.slice();
            updated[i] = { ...v, status, outputs, error };
        });
        if (updated === versions) return;
        if (result === nodes) result = nodes.slice();
        result[index] = { ...owner, metadata: { ...owner.metadata, generationVersions: updated } };
    });
    return result;
}
