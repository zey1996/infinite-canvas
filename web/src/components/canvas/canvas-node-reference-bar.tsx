import { Check, FileText, Image as ImageIcon, Library, Music2, Plus, Puzzle, Video, X } from "lucide-react";
import { Popover } from "antd";
import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { getGroupResourceNodes, isCanvasReferenceNode } from "@/lib/canvas/canvas-resource-references";
import { getImagePreviewRevision, previewUrlFor, subscribeImagePreviews } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { NodeGenerationContext } from "./canvas-node-generation";

export type CanvasReferencePicker = {
    registeredNodes: CanvasNodeData[];
    selectedIds: string[];
    onChange: (ids: string[]) => void;
    slots?: NodeGenerationContext["referenceSlots"];
};

export function CanvasNodeReferenceBar({ nodeId, nodes, connectedNodes, onDisconnect, onStartSelection, picker, mentionedIds = [], onRemoveMentions }: {
    nodeId: string;
    nodes: CanvasNodeData[];
    connectedNodes: CanvasNodeData[];
    onDisconnect?: (fromNodeId: string, toNodeId: string) => void;
    onStartSelection?: (nodeId: string) => void;
    picker?: CanvasReferencePicker;
    mentionedIds?: string[];
    onRemoveMentions?: (ids: ReadonlySet<string>) => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [query, setQuery] = useState("");
    const search = query.trim().toLowerCase();
    const candidates = picker?.registeredNodes.filter((node) => node.id !== nodeId && node.title.toLowerCase().includes(search)) ?? [];
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const wired = new Map<string, Set<string>>();
    for (const source of connectedNodes) {
        const resources = source.type === CanvasNodeType.Group ? getGroupResourceNodes(source.id, nodes) : [source];
        for (const node of resources) {
            if (!wired.has(node.id)) wired.set(node.id, new Set());
            wired.get(node.id)!.add(source.id);
        }
    }
    const selected = new Set(picker?.selectedIds);
    const mentions = new Map<string, Set<string>>();
    for (const id of mentionedIds) {
        const source = byId.get(id);
        const members = source?.type === CanvasNodeType.Group ? getGroupResourceNodes(id, nodes) : [];
        for (const item of members.length ? members.map((node) => node.id) : [id]) {
            if (!mentions.has(item)) mentions.set(item, new Set());
            mentions.get(item)!.add(id);
        }
    }
    const removableIds = new Set([...selected, ...mentions.keys()]);
    const slots = new Map(picker?.slots?.map((slot) => [slot.nodeId, slot]));
    const ids = new Set([...slots.keys(), ...wired.keys(), ...removableIds]);
    const remove = (id: string) => {
        if (selected.has(id)) picker?.onChange((picker?.selectedIds ?? []).filter((item) => item !== id));
        const mentionSources = mentions.get(id);
        if (mentionSources) onRemoveMentions?.(mentionSources);
        wired.get(id)?.forEach((sourceId) => onDisconnect?.(sourceId, nodeId));
    };
    return (
        <div className="mb-2">
            <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-medium" style={{ color: theme.node.muted }}>
                <span>{t("canvas.references.title")}</span>
                {picker ? (
                    <Popover trigger="click" placement="topRight" onOpenChange={(open) => { if (!open) setQuery(""); }} content={
                        <div data-canvas-no-zoom className="w-64" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
                            <input aria-label={t("canvas.references.searchGlobal")} placeholder={t("canvas.references.searchGlobal")} value={query} onChange={(event) => setQuery(event.target.value)} className="mb-1 w-full border-b bg-transparent px-2 py-1.5 text-sm outline-none" style={{ borderColor: theme.toolbar.border }} />
                            <div className="thin-scrollbar max-h-52 overflow-y-auto">
                                {candidates.map((node) => (
                                    <button type="button" key={node.id} aria-pressed={selected.has(node.id)} title={node.title} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-black/5 dark:hover:bg-white/10" onClick={() => picker.onChange(selected.has(node.id) ? picker.selectedIds.filter((id) => id !== node.id) : [...picker.selectedIds, node.id])}>
                                        <span className="min-w-0 flex-1 truncate">{node.title}</span>
                                        {selected.has(node.id) ? <Check className="size-3.5 shrink-0" /> : null}
                                    </button>
                                ))}
                                {!candidates.length ? <div className="px-2 py-2 text-xs" style={{ color: theme.node.muted }}>{t(search ? "canvas.references.noMatch" : "canvas.references.registryHint")}</div> : null}
                            </div>
                        </div>
                    }>
                        <button type="button" className="flex items-center gap-1 rounded px-1.5 py-1 hover:bg-black/5 dark:hover:bg-white/10"><Library className="size-3" />{t("canvas.references.global")}</button>
                    </Popover>
                ) : null}
            </div>
            <div className="thin-scrollbar flex min-h-12 gap-2 overflow-x-auto pb-1">
                {[...ids].map((id) => {
                    const node = byId.get(id);
                    const slot = slots.get(id);
                    return node && (!removableIds.has(id) || isCanvasReferenceNode(node, nodes)) ? <ReferenceItem key={id} node={node} badge={slot && t(`canvas.references.slots.${slot.type}`, { index: slot.index })} onRemove={wired.has(id) || removableIds.has(id) ? () => remove(id) : undefined} />
                        : <button key={id} type="button" title={t("canvas.references.missing")} className="grid size-12 shrink-0 place-items-center rounded-xl border" style={{ borderColor: theme.toolbar.border, color: theme.node.muted }} onClick={() => remove(id)}><X className="size-4" /></button>;
                })}
                <button type="button" className="grid size-12 shrink-0 place-items-center rounded-xl border bg-transparent transition hover:opacity-70" style={{ borderColor: theme.toolbar.border, color: theme.node.muted }} title={t("canvas.references.select")} onClick={() => onStartSelection?.(nodeId)}>
                    <Plus className="size-4" />
                </button>
            </div>
        </div>
    );
}

function ReferenceItem({ node, badge, onRemove }: { node: CanvasNodeData; badge?: string; onRemove?: () => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    const content = node.metadata?.content || resource?.url;
    const thumbnail = previewUrlFor(node.metadata?.storageKey) || content;
    const Icon = resource?.kind === "image" || node.type === CanvasNodeType.Image ? ImageIcon : resource?.kind === "video" || node.type === CanvasNodeType.Video ? Video : resource?.kind === "audio" || node.type === CanvasNodeType.Audio ? Music2 : resource?.kind === "text" || node.type === CanvasNodeType.Text ? FileText : Puzzle;
    return (
        <Popover placement="topLeft" mouseEnterDelay={0.15} title={node.title} content={<ReferencePreview node={node} content={content} />}>
            <div className="group relative grid size-12 shrink-0 place-items-center rounded-xl border" style={{ background: theme.toolbar.activeBg, borderColor: theme.toolbar.border }}>
                <span className="grid size-full place-items-center overflow-hidden rounded-[inherit]">
                    {(resource?.kind === "image" || node.type === CanvasNodeType.Image) && thumbnail ? <img src={thumbnail} alt="" loading="lazy" className="size-full object-cover" /> : (resource?.kind === "video" || node.type === CanvasNodeType.Video) && content ? <video src={content} className="size-full object-cover" muted preload="metadata" /> : <Icon className="size-4 opacity-65" />}
                </span>
                {badge ? <span className="pointer-events-none absolute bottom-0.5 right-0.5 rounded px-0.5 text-[9px] font-semibold tabular-nums" style={{ background: theme.toolbar.panel, color: theme.node.text }}>{badge}</span> : null}
                {onRemove ? <button type="button" className="absolute right-0 top-0 grid size-5 place-items-center rounded-full border opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-visible:opacity-100" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} aria-label={t("canvas.references.remove")} title={t("canvas.references.remove")} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onRemove(); }}><X className="size-3" /></button> : null}
            </div>
        </Popover>
    );
}

function ReferencePreview({ node, content }: { node: CanvasNodeData; content?: string }) {
    const { t } = useTranslation();
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    if ((resource?.kind === "image" || node.type === CanvasNodeType.Image) && content) return <img src={content} alt={node.title} className="max-h-52 w-72 rounded-lg object-contain" />;
    if ((resource?.kind === "video" || node.type === CanvasNodeType.Video) && content) return <video src={content} className="max-h-52 w-72 rounded-lg" muted controls />;
    if ((resource?.kind === "audio" || node.type === CanvasNodeType.Audio) && content) return <audio src={content} className="w-72" controls />;
    return <div className="max-h-52 w-72 overflow-auto whitespace-pre-wrap text-sm">{resource?.text || node.metadata?.content || node.metadata?.prompt || node.title || t("canvas.references.empty")}</div>;
}
