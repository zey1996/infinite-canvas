import { afterAll, expect, test } from "bun:test";
import type { AiConfig } from "../src/stores/use-config-store";

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const storage = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
});
afterAll(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
    Reflect.deleteProperty(globalThis, "videoAdapterTest");
});

const { defaultConfig } = await import("../src/stores/use-config-store");
const { createVideoGenerationTask, pollVideoGenerationTask, waitForVideoGenerationTask } = await import("../src/services/api/video");
const { resetInterruptedGeneration } = await import("../src/lib/canvas/canvas-generation-helpers");
const { CanvasNodeType } = await import("../src/types/canvas");
const script = `
return {
    async create() {
        globalThis.videoAdapterTest.created++;
        return { id: "remote-comfy-task" };
    },
    async poll(id) {
        globalThis.videoAdapterTest.queried.push({ id, baseUrl, apiKey, size: params.size, imageCount: images.length });
        if (globalThis.videoAdapterTest.queryError) throw new Error("temporary network error");
        if (globalThis.videoAdapterTest.failed) return { status: "failed", error: "GPU execution failed" };
        if (!globalThis.videoAdapterTest.done) return { status: "pending" };
        return { status: "completed", result: { url: baseUrl + "/view?filename=result.mp4" } };
    },
    polling: { intervalMs: 10000, timeoutMs: 86400000 },
};`;
const configFor = (script: string): AiConfig => ({
    ...defaultConfig,
    model: "comfy::h3",
    videoModel: "comfy::h3",
    size: "1280x720",
    channels: [{ id: "comfy", name: "ComfyUI", baseUrl: "http://comfy.test:8188", apiKey: "original-test-key", apiFormat: "openai", models: [{ name: "h3", capability: "video", script }] }],
});
type TestState = { created: number; done: boolean; failed: boolean; queryError?: boolean; queried: Array<{ id: string; baseUrl: string; apiKey: string; size: string; imageCount: number }> };
function reset() {
    const state: TestState = { created: 0, done: false, failed: false, queried: [] };
    Object.assign(globalThis, { videoAdapterTest: state });
    return state;
}

test("serialized video tasks resume with their original adapter and endpoint without resubmitting", async () => {
    const state = reset();
    const config = configFor(script);
    const task = JSON.parse(JSON.stringify(await createVideoGenerationTask(config, "prompt")));
    expect(state.created).toBe(1);
    expect(JSON.stringify(task)).not.toContain("original-test-key");
    const changed = configFor('throw new Error("new script must not run for an existing task");');
    changed.channels[0].baseUrl = "http://another-server.test";
    changed.channels[0].apiKey = "updated-test-key";
    expect(await pollVideoGenerationTask(changed, task)).toEqual({ status: "pending" });
    state.done = true;
    expect(await waitForVideoGenerationTask(changed, task)).toEqual({ url: "http://comfy.test:8188/view?filename=result.mp4", mimeType: "video/mp4" });
    expect(state.created).toBe(1);
    expect(state.queried[0]).toEqual({ id: "remote-comfy-task", baseUrl: "http://comfy.test:8188", apiKey: "updated-test-key", size: "1280x720", imageCount: 0 });
    const node = { id: "video", type: CanvasNodeType.Video, title: "Video", position: { x: 0, y: 0 }, width: 320, height: 180, metadata: { status: "loading" as const, videoTaskId: task.id, videoTaskProvider: task.provider, videoTaskContext: task.context } };
    expect(resetInterruptedGeneration([node])[0].metadata?.status).toBe("loading");
});

test("terminal failures are distinguished from query errors and missing channels never fall back", async () => {
    const state = reset();
    const config = configFor(script);
    const task = await createVideoGenerationTask(config, "prompt");
    state.queryError = true;
    await expect(waitForVideoGenerationTask(config, task)).rejects.toMatchObject({ name: "Error", message: "temporary network error" });
    state.queryError = false;
    state.failed = true;
    await expect(waitForVideoGenerationTask(config, task)).rejects.toMatchObject({ name: "VideoTaskFailed", message: "GPU execution failed" });
    const queryCount = state.queried.length;
    await expect(pollVideoGenerationTask({ ...config, channels: [] }, task)).rejects.toBeInstanceOf(Error);
    expect(state.queried.length).toBe(queryCount);
    expect(state.created).toBe(1);
});

test("direct-result scripts remain supported and invalid adapters cannot submit", async () => {
    const task = await createVideoGenerationTask(configFor('return { url: "https://example.com/video.mp4" };'), "prompt");
    expect(task.context).toBeUndefined();
    expect(await pollVideoGenerationTask(configFor(""), task)).toEqual({ status: "completed", result: { url: "https://example.com/video.mp4", mimeType: "video/mp4" } });
    const state = reset();
    await expect(createVideoGenerationTask(configFor('return { create() { globalThis.videoAdapterTest.created++; } };'), "prompt")).rejects.toBeInstanceOf(Error);
    expect(state.created).toBe(0);
});
