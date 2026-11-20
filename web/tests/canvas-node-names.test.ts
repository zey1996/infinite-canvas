import assert from "node:assert/strict";
import { test } from "node:test";
import { ensureUniqueCanvasNodeNames } from "../src/lib/canvas/canvas-node-names.ts";
import type { CanvasNodeData } from "../src/types/canvas";

const node = (id: string, title: string): CanvasNodeData => ({
    id,
    title,
    type: "image",
    position: { x: 0, y: 0 },
    width: 320,
    height: 180,
});

test("new nodes cannot take a name from an existing node even if inserted before it", () => {
    const existing = node("original", "海边");
    const reserved = node("numbered", "海边 (2)");
    const result = ensureUniqueCanvasNodeNames([node("new", " 海边 "), existing, reserved], [existing, reserved]);
    assert.deepEqual(result.map((item) => item.title), ["海边 (3)", "海边", "海边 (2)"]);
    assert.equal(result[1], existing);
});

test("restoring a canvas disambiguates names but keeps reference IDs stable", () => {
    const nodes = [node("one", "Scene"), node("two", "scene"), node("three", "SCENE"), node("four", "Scene (2)")];
    const result = ensureUniqueCanvasNodeNames(nodes);
    assert.deepEqual(result.map((item) => item.title), ["Scene", "scene (3)", "SCENE (4)", "Scene (2)"]);
    assert.deepEqual(result.map((item) => item.id), nodes.map((item) => item.id));
});
