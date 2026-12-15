import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runScript } from "../src/script.ts";
import axios from "axios";

for (const name of ["image", "image_character_swap", "video", "save_video", "yz"]) {
    test(name, async (t) => {
        const image = name.startsWith("image");
        const script = readFileSync(new URL(`../../../script/minimaxh3_${name}.js`, import.meta.url), "utf8");
        const config = { baseUrl: "https://example.invalid", apiKey: "unused" };
        const host = { mapUrl: url => url, toBlob: async () => new Blob(["ref"], { type: "image/png" }), toDataUrl: async () => "data:image/png;base64,QQ==" };
        const calls = [];
        t.mock.method(axios, "request", async ({ url, data, headers }) => {
            const path = new URL(url).pathname;
            calls.push(path);
            assert.equal(headers?.Authorization, undefined);
            if (path === "/upload/image") return { data: { name: "ref.png" } };
            if (path === "/prompt") {
                assert.ok(Object.values(data.prompt).some(node => node.class_type === "LoadImage"));
                return { data: { prompt_id: "job" } };
            }
            if (path === "/history/job") {
                const value = { images: [{ filename: "out.png" }], gifs: [{ filename: "out.mp4" }] };
                return { data: { job: { outputs: { save_image: value, save_video: value, video_combine: value, 92: value } } } };
            }
            assert.equal(path, "/view");
            return { data: new Blob(["out"]) };
        });
        const args = { capability: image ? "image" : "video", script, config, prompt: "test", images: ["ref"], options: { size: "1024x1024", ratio: "1:1", resolution: "720p", seconds: 5 } };
        const result = await runScript(args, host);
        if (image) assert.equal(result.length, 1);
        else {
            assert.equal(result.id, "job");
            const state = await runScript({ script, config, capability: "video", taskId: result.id }, host);
            assert.equal(state.status, "completed");
        }
        assert.deepEqual(calls, ["/upload/image", "/prompt", "/history/job", "/view"]);
    });
}
