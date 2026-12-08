import type { AiTextMessage } from "@/services/api/image";
import i18n from "@/i18n";
import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { CanvasNodeType, type CanvasConnection, type CanvasGenerationMode, type CanvasNodeData } from "@/types/canvas";
import { getGenerationResourceNodes, getGroupResourceNodes, isCanvasReferenceNode } from "@/lib/canvas/canvas-resource-references";
import { getNamedReferenceIds, NODE_REFERENCE_PATTERN } from "@/lib/canvas/canvas-reference-tokens";
import { getNodeDefinition } from "@/lib/canvas/node-registry";

export type NodeGenerationContext = {
    prompt: string;
    referenceImages: ReferenceImage[];
    referenceVideos: ReferenceVideo[];
    referenceAudios: ReferenceAudio[];
    textCount: number;
    imageCount: number;
    videoCount: number;
    audioCount: number;
    referenceSlots: { nodeId: string; type: NodeGenerationResourceInput["type"]; index: number; title: string; text?: string }[];
};

type NodeGenerationResourceInput = {
    nodeId: string;
    type: "text" | "image" | "video" | "audio";
    title: string;
    text?: string;
    image?: ReferenceImage;
    video?: ReferenceVideo;
    audio?: ReferenceAudio;
};

type NodeGenerationGroupInput = {
    nodeId: string;
    type: "group";
    title: string;
    children: NodeGenerationResourceInput[];
};

export type NodeGenerationInput = NodeGenerationResourceInput | NodeGenerationGroupInput;

export function buildNodeGenerationContext(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[], prompt: string, options: { includeSourceImage?: boolean; mode?: CanvasGenerationMode; preview?: boolean } = {}): NodeGenerationContext {
    const sourceNode = nodes.find((node) => node.id === nodeId);
    const isVideo = (options.mode ?? sourceNode?.metadata?.generationMode ?? sourceNode?.type) === "video";
    const connected = buildNodeGenerationInputs(nodeId, nodes, connections, isVideo);
    const namedIds = getNamedReferenceIds(prompt);
    const globalIds = sourceNode?.metadata?.globalReferenceNodeIds ?? [];
    const inputs = appendNamedGenerationInputs(nodeId, nodes, connected, [...globalIds, ...namedIds]);
    const inputById = new Map(inputs.map((input) => [input.nodeId, input]));
    if (!options.preview && [...globalIds, ...namedIds].some((id) => !inputById.has(id))) {
        throw new Error(i18n.t("canvas.composer.missingReference"));
    }
    if (sourceNode?.type === CanvasNodeType.Config && (sourceNode.metadata?.composerContent?.trim() || namedIds.length)) {
        const globalSet = new Set(globalIds);
        return buildComposerGenerationContext(inputById, prompt, isVideo ? inputs : inputs.filter((input) => globalSet.has(input.nodeId)));
    }

    const sourceInput = options.includeSourceImage && sourceNode?.type === CanvasNodeType.Image && sourceNode.metadata?.content ? readNodeGenerationResource(sourceNode) : [];
    const resourceInputs = flattenGenerationInputs([...sourceInput, ...inputs]);
    const counts = { image: 0, video: 0, audio: 0, text: 0 };
    const labels = new Map(resourceInputs.map((input) => [input.nodeId, generationLabel(input.type, counts[input.type]++)]));
    const upstreamText = resourceInputs.flatMap((input) => (input.text ? [textBlock(labels.get(input.nodeId)!, input.text)] : [])).join("\n\n");
    // Existing connected labels keep their positions. Named inputs are appended in mention order.
    const resolvedPrompt = prompt.replace(NODE_REFERENCE_PATTERN, (_, id: string) => {
        const input = inputById.get(id);
        if (!input) return "";
        return flattenGenerationInputs([input]).map((resource) => formatReferenceLabel(resource, labels.get(resource.nodeId)!)).join("、");
    });
    const referenceImages = resourceInputs.map((input) => input.image).filter((image): image is ReferenceImage => Boolean(image));
    const referenceVideos = resourceInputs.map((input) => input.video).filter((video): video is ReferenceVideo => Boolean(video));
    const referenceAudios = resourceInputs.map((input) => input.audio).filter((audio): audio is ReferenceAudio => Boolean(audio));

    return {
        prompt: upstreamText ? `${resolvedPrompt}\n\n${upstreamText}` : resolvedPrompt,
        referenceImages,
        referenceVideos,
        referenceAudios,
        textCount: resourceInputs.filter((input) => input.type === "text").length,
        imageCount: referenceImages.length,
        videoCount: referenceVideos.length,
        audioCount: referenceAudios.length,
        referenceSlots: referenceSlots(resourceInputs),
    };
}

function buildComposerGenerationContext(inputByNodeId: Map<string, NodeGenerationInput>, prompt: string, extraInputs: NodeGenerationInput[]): NodeGenerationContext {
    const selectedInputs: NodeGenerationResourceInput[] = [];
    const labelByNodeId = new Map<string, string>();
    const textBlocks: string[] = [];
    const counts = { image: 0, video: 0, audio: 0, text: 0 };
    const add = (resource: NodeGenerationResourceInput) => {
        let label = labelByNodeId.get(resource.nodeId);
        if (!label) {
            label = generationLabel(resource.type, counts[resource.type]++);
            labelByNodeId.set(resource.nodeId, label);
            selectedInputs.push(resource);
            if (resource.type === "text") textBlocks.push(textBlock(label, resource.text || ""));
        }
        return formatReferenceLabel(resource, label);
    };
    let nextPrompt = prompt.replace(NODE_REFERENCE_PATTERN, (_, id: string) => {
        const input = inputByNodeId.get(id);
        return input ? flattenGenerationInputs([input]).map(add).join("、") : "";
    });
    flattenGenerationInputs(extraInputs).forEach(add);
    if (textBlocks.length) nextPrompt = `${nextPrompt.trim()}\n\n${textBlocks.join("\n\n")}`;
    const referenceImages = selectedInputs.map((input) => input.image).filter((image): image is ReferenceImage => Boolean(image));
    const referenceVideos = selectedInputs.map((input) => input.video).filter((video): video is ReferenceVideo => Boolean(video));
    const referenceAudios = selectedInputs.map((input) => input.audio).filter((audio): audio is ReferenceAudio => Boolean(audio));

    return {
        prompt: nextPrompt,
        referenceImages,
        referenceVideos,
        referenceAudios,
        textCount: counts.text,
        imageCount: referenceImages.length,
        videoCount: referenceVideos.length,
        audioCount: referenceAudios.length,
        referenceSlots: referenceSlots(selectedInputs),
    };
}

export function buildNodeGenerationInputs(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[], includeOwnInputs = false): NodeGenerationInput[] {
    return getGenerationResourceNodes(nodeId, nodes, connections, includeOwnInputs).flatMap((node) => readGenerationInput(node, nodes));
}

export function appendNamedGenerationInputs(nodeId: string, nodes: CanvasNodeData[], connected: NodeGenerationInput[], mentionedIds: string[]) {
    if (!mentionedIds.length) return connected;
    const excluded = new Set([nodeId, ...connected.map((input) => input.nodeId)]);
    const nodesById = new Map(nodes.map((node) => [node.id, node]));
    const candidates = mentionedIds.map((id) => nodesById.get(id));
    const named = candidates.flatMap((node) => {
        if (!node?.title.trim() || excluded.has(node.id) || !isCanvasReferenceNode(node, nodes)) return [];
        excluded.add(node.id);
        return readGenerationInput(node, nodes);
    });
    return named.length ? [...connected, ...named] : connected;
}

function readGenerationInput(node: CanvasNodeData, nodes: CanvasNodeData[]): NodeGenerationInput[] {
    if (node.type !== CanvasNodeType.Group) return readNodeGenerationResource(node);
    const children = getGroupResourceNodes(node.id, nodes).flatMap(readNodeGenerationResource);
    return children.length ? [{ nodeId: node.id, type: "group", title: node.title, children }] : [];
}

function referenceSlots(inputs: NodeGenerationResourceInput[]): NodeGenerationContext["referenceSlots"] {
    const count = { image: 0, video: 0, audio: 0, text: 0 };
    return inputs.map(({ nodeId, type, title, text }) => ({ nodeId, type, title, text, index: ++count[type] }));
}

function formatReferenceLabel(resource: NodeGenerationResourceInput, label: string) {
    return resource.type === "text" ? `【${label}】` : label;
}

function flattenGenerationInputs(inputs: NodeGenerationInput[]) {
    const resources = inputs.flatMap((input) => (input.type === "group" ? input.children : [input]));
    return [...new Map(resources.map((input) => [input.nodeId, input])).values()];
}

function readNodeGenerationResource(node: CanvasNodeData): NodeGenerationResourceInput[] {
    const image = readReferenceImage(node);
    if (image) return [{ nodeId: node.id, type: "image", title: node.title, image }];
    const video = readReferenceVideo(node);
    if (video) return [{ nodeId: node.id, type: "video", title: node.title, video }];
    const audio = readReferenceAudio(node);
    if (audio) return [{ nodeId: node.id, type: "audio", title: node.title, audio }];
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    if (resource?.kind === "image" && resource.url) return [{ nodeId: node.id, type: "image", title: node.title, image: { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata?.mimeType || "image/png", dataUrl: resource.url, storageKey: node.metadata?.storageKey } }];
    if (resource?.kind === "video" && resource.url) return [{ nodeId: node.id, type: "video", title: node.title, video: { id: node.id, name: `${node.title || node.id}.mp4`, type: node.metadata?.mimeType || "video/mp4", url: resource.url, storageKey: node.metadata?.storageKey } }];
    if (resource?.kind === "audio" && resource.url) return [{ nodeId: node.id, type: "audio", title: node.title, audio: { id: node.id, name: `${node.title || node.id}.mp3`, type: node.metadata?.mimeType || "audio/mpeg", url: resource.url, storageKey: node.metadata?.storageKey } }];
    if (resource?.kind === "text" && resource.text) return [{ nodeId: node.id, type: "text", title: node.title, text: resource.text }];
    const text = readNodeTextInput(node);
    return text ? [{ nodeId: node.id, type: "text", title: node.title, text }] : [];
}

export function buildNodeResponseMessages(context: NodeGenerationContext): AiTextMessage[] {
    if (!context.referenceImages.length) {
        return [{ role: "user", content: context.prompt }];
    }

    return [
        {
            role: "user",
            content: [{ type: "text" as const, text: context.prompt }, ...context.referenceImages.map((image) => ({ type: "image_url" as const, image_url: { url: image.dataUrl } }))],
        },
    ];
}

export async function hydrateNodeGenerationContext(context: NodeGenerationContext) {
    const { imageToDataUrl } = await import("@/services/image-storage");
    return { ...context, referenceImages: await Promise.all(context.referenceImages.map(async (image) => ({ ...image, dataUrl: await imageToDataUrl(image) }))) };
}

function readNodeTextInput(node: CanvasNodeData) {
    if (node.type === CanvasNodeType.Text) return node.metadata?.content || node.metadata?.prompt || "";
    return node.metadata?.prompt || "";
}

function textBlock(label: string, text: string) {
    return `【${label}】\n${text}`;
}

function generationLabel(type: NodeGenerationResourceInput["type"], index: number) {
    if (type === "image") return imageReferenceLabel(index);
    if (type === "video") return i18n.t("canvas.configNode.videoReferences") + ` ${index + 1}`;
    if (type === "audio") return i18n.t("canvas.configNode.audioReferences") + ` ${index + 1}`;
    return i18n.t("canvas.composer.resources.text", { index: index + 1 });
}

function readReferenceImage(node: CanvasNodeData): ReferenceImage | null {
    if (node.type !== CanvasNodeType.Image || !node.metadata?.content) return null;
    return {
        id: node.id,
        name: `${node.title || node.id}.png`,
        type: node.metadata.mimeType || "image/png",
        dataUrl: node.metadata.content,
        storageKey: node.metadata.storageKey,
    };
}

function readReferenceVideo(node: CanvasNodeData): ReferenceVideo | null {
    if (node.type !== CanvasNodeType.Video || !node.metadata?.content) return null;
    return {
        id: node.id,
        name: `${node.title || node.id}.mp4`,
        type: node.metadata.mimeType || "video/mp4",
        url: node.metadata.content,
        storageKey: node.metadata.storageKey,
        bytes: node.metadata.bytes,
        width: node.metadata.naturalWidth,
        height: node.metadata.naturalHeight,
        durationMs: node.metadata.durationMs,
    };
}

function readReferenceAudio(node: CanvasNodeData): ReferenceAudio | null {
    if (node.type !== CanvasNodeType.Audio || !node.metadata?.content) return null;
    return {
        id: node.id,
        name: `${node.title || node.id}.mp3`,
        type: node.metadata.mimeType || "audio/mpeg",
        url: node.metadata.content,
        storageKey: node.metadata.storageKey,
        durationMs: node.metadata.durationMs,
    };
}
