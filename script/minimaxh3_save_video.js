// 复制全文到视频模型的「调用脚本」；需要支持异步适配器的项目版本。
// Base URL 填 ComfyUI 地址，API Key 可填 unused（不发送）。
// 比例/分辨率/时长来自画布；参考图片、视频、音频均可为空，参考视频需 24 fps。
// 视频音轨优先于独立音频编号。任务 ID 由画布管理，刷新后只查询，不重复提交。
async function main(params) {
  const { baseUrl, prompt, images, videos, audios, taskId, options, utils } = params;
  const { request, toBlob } = utils;
  const enableLora = false; // true：Lightning LoRA / 4 步；false：原模型 / 20 步。
  const endpoint = baseUrl.trim().replace(/\/+$/, "");

  async function call(path, options = {}) {
    try {
      return await request({ ...options, url: `${endpoint}${path}` });
    } catch (error) {
      const detail = error.response?.data;
      throw new Error(`ComfyUI ${path} 请求失败：${detail ? JSON.stringify(detail) : error.message}`);
    }
  }

  async function upload(blob, extension) {
    const form = new FormData();
    form.append("image", blob, `canvas-${crypto.randomUUID()}.${extension}`);
    form.append("type", "input");
    const uploaded = await call("/upload/image", { method: "post", data: form });
    if (!uploaded.name) throw new Error("参考素材上传失败：没有返回文件名");
    return uploaded.subfolder ? `${uploaded.subfolder}/${uploaded.name}` : uploaded.name;
  }

  async function create() {
    const pixels = String(options.size || "").match(/^(\d+)x(\d+)$/);
    const [rw, rh] = options.ratio.split(":").map(Number);
    const resolution = Number(options.resolution.replace(/p$/i, ""));
    const width = Math.max(32, Math.round((pixels ? Number(pixels[1]) : resolution * Math.max(1, rw / rh)) / 32) * 32);
    const height = Math.max(32, Math.round((pixels ? Number(pixels[2]) : resolution * Math.max(1, rh / rw)) / 32) * 32);
    const frames = Math.max(5, Math.round(Number(options.seconds) * 24));
    const length = frames + (5 - frames % 17 + 17) % 17;
    const workflow = {
      "92": {"inputs": {"filename_prefix": "video/MiniMax_H3", "format": "auto", "format.codec": "auto", "video": ["130", 0]}, "class_type": "SaveVideo"},
      "119": {"inputs": {"vae_name": "minimax_h3_video_vae_int8_convrot.safetensors"}, "class_type": "VAELoader"},
      "120": {"inputs": {"vae_name": "minimax_h3_audio_vae_fp32.safetensors"}, "class_type": "VAELoader"},
      "121": {"inputs": {"samples": ["125", 0], "vae": ["120", 0]}, "class_type": "VAEDecodeAudio"},
      "122": {"inputs": {"samples": ["125", 0], "vae": ["119", 0]}, "class_type": "VAEDecode"},
      "123": {"inputs": {"sampler_name": "res_multistep"}, "class_type": "KSamplerSelect"},
      "124": {"inputs": {"scheduler": "simple", "steps": 20, "denoise": 1, "model": ["127", 0]}, "class_type": "BasicScheduler"},
      "125": {"inputs": {"noise": ["129", 0], "guider": ["126", 0], "sampler": ["123", 0], "sigmas": ["124", 0], "latent_image": ["136", 1]}, "class_type": "SamplerCustomAdvanced"},
      "126": {"inputs": {"model": ["127", 0], "conditioning": ["136", 0]}, "class_type": "BasicGuider"},
      "127": {"inputs": {"unet_name": "minimax_h3_ref2va_pruned_int8_convrot.safetensors", "weight_dtype": "default"}, "class_type": "UNETLoader"},
      "128": {"inputs": {"clip_name": "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", "type": "minimax", "device": "default"}, "class_type": "CLIPLoader"},
      "129": {"inputs": {"noise_seed": 261662374822964}, "class_type": "RandomNoise"},
      "130": {"inputs": {"fps": 24, "bit_depth": 8, "color_space": "sRGB", "codec": "none", "images": ["122", 0], "audio": ["121", 0]}, "class_type": "CreateVideo"},
      "136": {"inputs": {"prompt": prompt, "width": width, "height": height, "length": length, "ref_image_size": "match", "clip": ["128", 0], "vae": ["119", 0], "audio_vae": ["120", 0]}, "class_type": "MiniMaxH3ReferenceToVideo"}
    };

    if (enableLora) {
      workflow["145"] = { class_type: "LoraLoaderModelOnly", inputs: { model: ["127", 0], lora_name: "minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors", strength_model: 1 } };
      workflow["126"].inputs.model = ["145", 0];
      workflow["124"].inputs.steps = 4;
    }

    if (images.length > 9) throw new Error("MiniMax H3 节点最多支持 9 张参考图片");

    for (const [index, dataUrl] of images.entries()) {
      const blob = await toBlob(dataUrl);
      const extension = blob.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
      const filename = await upload(blob, extension);
      const id = `canvas_reference_${index}`;
      workflow[id] = { class_type: "LoadImage", inputs: { image: filename } };
      // ComfyUI API 使用从 0 开始的扁平点号键；提示词里的 Picture 从 1 开始。
      workflow["136"].inputs[`ref_images.ref_image_${index}`] = [id, 0];
    }

    for (const [index, video] of videos.entries()) {
      const blob = await toBlob(video);
      const filename = await upload(blob, blob.type.split("/")[1]?.split(";")[0] || "mp4");
      const loadId = `canvas_video_${index}`;
      const componentsId = `canvas_video_components_${index}`;
      workflow[loadId] = { class_type: "LoadVideo", inputs: { file: filename } };
      workflow[componentsId] = { class_type: "GetVideoComponents", inputs: { video: [loadId, 0] } };
      workflow["136"].inputs[`ref_videos.ref_video_${index}`] = [componentsId, 0];
      workflow["136"].inputs[`ref_video_audios.ref_video_audio_${index}`] = [componentsId, 1];
    }

    for (const [index, audio] of audios.entries()) {
      const blob = await toBlob(audio);
      const filename = await upload(blob, blob.type.split("/")[1]?.split(";")[0] || "wav");
      const id = `canvas_audio_${index}`;
      workflow[id] = { class_type: "LoadAudio", inputs: { audio: filename } };
      workflow["136"].inputs[`ref_audios.ref_audio_${index}`] = [id, 0];
    }

    const created = await call("/prompt", { method: "post", data: { prompt: workflow } });
    if (!created.prompt_id || Object.keys(created.node_errors || {}).length) {
      throw new Error(`ComfyUI 工作流校验失败：${JSON.stringify(created)}`);
    }
    return { id: created.prompt_id };
  }

  async function query(taskId) {
    const history = await call(`/history/${encodeURIComponent(taskId)}`, { method: "get" });
    const task = history[taskId];
    if (!task) return { status: "pending" };
    const failure = task.status?.messages?.find(([type]) => type === "execution_error" || type === "execution_interrupted");
    if (failure || task.status?.status_str === "error") {
      return { status: "failed", error: failure?.[1]?.exception_message || "ComfyUI 工作流执行失败或已中断" };
    }
    const file = task.outputs?.["92"]?.images?.[0];
    if (!file?.filename) {
      return task.status?.completed
        ? { status: "failed", error: "ComfyUI 已完成，但 SaveVideo 节点 92 没有返回视频文件" }
        : { status: "pending" };
    }
    const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder || "", type: file.type || "output" });
    const blob = await call(`/view?${query}`, { method: "get", responseType: "blob" });
    return { status: "completed", result: { blob } };
  }

  if (!taskId) return create();
  return utils.poll(
    () => query(taskId),
    state => state.status === "pending" ? null : state,
    { intervalMs: 10_000, timeoutMs: 24 * 60 * 60 * 1000 },
  );
}
