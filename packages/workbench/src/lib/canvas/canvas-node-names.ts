import type { CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";

export function canvasNodeNameKey(title: string) {
    return title.trim().toLowerCase();
}

export function ensureUniqueCanvasNodeNames(nodes: CanvasNodeData[], previous: CanvasNodeData[] = []) {
    if (nodes.length === previous.length && nodes.every((node, index) => {
        const old = previous[index];
        return node === old || (node.id === old.id && node.title === old.title);
    })) return nodes;

    const previousTitles = new Map(previous.map((node) => [node.id, node.title]));
    const owners = new Map<string, string>();
    for (const node of nodes) {
        const key = canvasNodeNameKey(node.title);
        if (!owners.has(key) || previousTitles.get(node.id) === node.title) owners.set(key, node.id);
    }
    const nextSuffix = new Map<string, number>();
    return nodes.map((node) => {
        const key = canvasNodeNameKey(node.title);
        if (owners.get(key) === node.id) return node;
        const base = node.title.trim();
        let suffix = nextSuffix.get(key) ?? 2;
        let title = `${base} (${suffix})`;
        while (owners.has(canvasNodeNameKey(title))) title = `${base} (${++suffix})`;
        owners.set(canvasNodeNameKey(title), node.id);
        nextSuffix.set(key, suffix + 1);
        return { ...node, title };
    });
}
