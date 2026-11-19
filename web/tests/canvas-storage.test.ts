import assert from "node:assert/strict";
import { test } from "node:test";
import type { StateStorage, StorageValue } from "zustand/middleware";
import { createCanvasStorage } from "../src/stores/canvas/canvas-storage.ts";
import type { CanvasProject, CanvasStore } from "../src/stores/canvas/use-canvas-store";

const key = "infinite-canvas:canvas_store";
const metaKey = `${key}:meta`;
const projectKey = (id: string) => `${key}:project:${id}`;
const project = (id: string): CanvasProject => ({ id, title: id, createdAt: "created", updatedAt: "updated", nodes: [], connections: [], chatSessions: [], activeChatId: null, backgroundMode: "lines", showImageInfo: false, viewport: { x: 0, y: 0, k: 1 } });
const value = (projects: CanvasProject[], deletedProjects: CanvasStore["deletedProjects"] = []): StorageValue<CanvasStore> => ({ state: { projects, deletedProjects } as CanvasStore, version: 0 });

function memoryStore() {
    const data = new Map<string, string>();
    const writes: string[] = [];
    let beforeWrite: ((key: string) => Promise<void>) | undefined;
    const store: StateStorage = {
        getItem: async (key) => data.get(key) ?? null,
        setItem: async (key, value) => { await beforeWrite?.(key); writes.push(key); data.set(key, value); },
        removeItem: async (key) => { data.delete(key); },
    };
    return { data, writes, store, onWrite: (callback?: typeof beforeWrite) => { beforeWrite = callback; } };
}

test("legacy projects migrate without modifying the original record; only changed projects are written", async () => {
    const db = memoryStore();
    const legacy = JSON.stringify(value([project("a"), project("b")]));
    db.data.set(key, legacy);
    const adapter = createCanvasStorage(db.store, key);
    const loaded = await adapter.storage.getItem(key);
    assert.deepEqual(loaded?.state.projects.map((item) => item.id), ["a", "b"]);
    assert.equal(db.data.get(key), legacy);
    db.writes.length = 0;
    const state = loaded!.state;
    const changed = { ...state.projects[0], viewport: { x: 100, y: 200, k: 2 } };
    adapter.storage.setItem(key, value([changed, state.projects[1]], state.deletedProjects));
    await adapter.flush();
    assert.deepEqual(db.writes, [projectKey("a")]);
    assert.equal(db.data.get(key), legacy);
    const reloaded = await createCanvasStorage(db.store, key).storage.getItem(key);
    assert.deepEqual(reloaded?.state.projects[0].viewport, changed.viewport);
});

test("deletion and project order survive reload without resurrecting legacy projects", async () => {
    const db = memoryStore();
    db.data.set(key, JSON.stringify(value([project("a"), project("b"), project("c")])));
    const adapter = createCanvasStorage(db.store, key);
    const loaded = (await adapter.storage.getItem(key))!;
    adapter.storage.setItem(key, value([loaded.state.projects[2], loaded.state.projects[0]], [{ id: "b", deletedAt: "deleted" }]));
    await adapter.flush();
    assert.equal(db.data.has(projectKey("b")), false);
    const restored = (await createCanvasStorage(db.store, key).storage.getItem(key))!;
    assert.deepEqual(restored.state.projects.map((item) => item.id), ["c", "a"]);
    assert.deepEqual(restored.state.deletedProjects, [{ id: "b", deletedAt: "deleted" }]);
});

test("failed writes remain retryable and flush durably saves a pending video task", async () => {
    const db = memoryStore();
    const adapter = createCanvasStorage(db.store, key);
    await adapter.storage.getItem(key);
    const pending = project("video");
    pending.nodes = [{ id: "node", type: "video", title: "Video", position: { x: 0, y: 0 }, width: 420, height: 236, metadata: { videoTaskId: "remote-task", videoTaskProvider: "plugin", status: "loading" } }];
    adapter.storage.setItem(key, value([pending]));
    db.onWrite(async () => { throw new Error("disk full"); });
    await assert.rejects(adapter.flush(), /disk full/);
    assert.equal(db.data.has(metaKey), false);
    db.onWrite();
    await adapter.flush();
    const restored = await createCanvasStorage(db.store, key).storage.getItem(key);
    assert.equal(restored?.state.projects[0].nodes[0].metadata?.videoTaskId, "remote-task");
});

test("overlapping saves commit in order and flush waits for the latest snapshot", async () => {
    const db = memoryStore();
    const adapter = createCanvasStorage(db.store, key);
    await adapter.storage.getItem(key);
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const writing = new Promise<void>((resolve) => { started = resolve; });
    db.onWrite(async (name) => { if (name === projectKey("a")) { started(); await gate; } });
    const original = project("a");
    adapter.storage.setItem(key, value([original]));
    const first = adapter.flush();
    await writing;
    adapter.storage.setItem(key, value([{ ...original, title: "Latest" }]));
    const last = adapter.flush();
    release();
    await Promise.all([first, last]);
    assert.equal(JSON.parse(db.data.get(projectKey("a"))!).title, "Latest");
});

test("incomplete or unknown manifests never fall back to stale legacy data or allow writes", async () => {
    for (const version of [1, 99]) {
        const db = memoryStore();
        db.data.set(key, JSON.stringify(value([project("stale")])));
        db.data.set(metaKey, JSON.stringify({ version, stateVersion: 0, projectIds: ["missing"], deletedProjects: [] }));
        const adapter = createCanvasStorage(db.store, key);
        await assert.rejects(Promise.resolve(adapter.storage.getItem(key)), Error);
        adapter.storage.setItem(key, value([]));
        await adapter.flush();
        assert.deepEqual(db.writes, []);
    }
});

test("interrupted migration retains legacy data and can be retried; clear removes both formats", async () => {
    const db = memoryStore();
    const legacy = JSON.stringify(value([project("a")]));
    db.data.set(key, legacy);
    db.onWrite(async (name) => { if (name === metaKey) throw new Error("interrupted"); });
    await assert.rejects(Promise.resolve(createCanvasStorage(db.store, key).storage.getItem(key)), /interrupted/);
    assert.equal(db.data.get(key), legacy);
    assert.equal(db.data.has(metaKey), false);
    db.onWrite();
    const adapter = createCanvasStorage(db.store, key);
    await adapter.storage.getItem(key);
    await adapter.storage.removeItem(key);
    assert.equal(db.data.size, 0);
});
