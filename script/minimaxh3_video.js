// YZ金鱼 MiniMax H3 终极篇：复制全文到视频模型的「调用脚本」。
// 使用 1.0 视频任务协议；提交的工作流完整嵌入，无需读取本地 JSON。
// 保留 SelfLift、稀疏注意力、SigmaShift、分块前馈和预览节点；需安装原工作流依赖。
// Base URL 填 ComfyUI 地址，API Key 可填 unused（不发送）。
// 比例/分辨率/时长来自画布；参考图片、视频、音频均可为空，参考视频需 24 fps。
// 视频音轨优先于独立音频编号。任务 ID 由画布管理，刷新后只查询，不重复提交。
// 每次提交使用随机种子，避免同一提示词反复生成相同视频。
// 默认保持新工作流的两层 LoRA、12 步和第 6 步切换；关闭 LoRA 不自动改采样参数。
async function main(params) {
  const { baseUrl, prompt, images, videos, audios, taskId, options, utils } = params;
  const { request, toBlob } = utils;
  const enableLora = true; // lora_dmad：dmad_full_dareties，强度 0.8。
  const enableStyleLora = true; // lora_style：MysticXXX_MMH3-V1，强度 0.35。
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
    const seed = Math.floor(Math.random() * 2 ** 48);
    const workflow = {
      unet_loader: {"inputs": {"unet_name": "minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors", "weight_dtype": "default"}, "class_type": "UNETLoader"},
      clip_loader: {"inputs": {"clip_name": "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", "type": "minimax", "device": "default"}, "class_type": "CLIPLoader"},
      vae_video_loader: {"inputs": {"vae_name": "minimax_h3_video_vae_int8_convrot.safetensors"}, "class_type": "VAELoader"},
      vae_audio_loader: {"inputs": {"vae_name": "minimax_h3_audio_vae_fp32.safetensors"}, "class_type": "VAELoader"},
      lora_dmad: {"inputs": {"lora_name": "minimax_h3_dmad_full_dareties_v4_step600_comfy_fro.safetensors", "strength_model": 0.8, "model": ["unet_loader", 0]}, "class_type": "LoraLoaderModelOnly"},
      lora_style: {"inputs": {"lora_name": "MysticXXX_MMH3-V1.safetensors", "strength_model": 0.35, "model": ["lora_dmad", 0]}, "class_type": "LoraLoaderModelOnly"},
      attention_backend: {"inputs": {"attention": "comfy kitchen attention", "model": ["lora_style", 0]}, "class_type": "ModelAttentionBackend"},
      block_sparse_attention: {"inputs": {"selection": "sol-attn", "selection.tau": 1.3, "start_percent": 0.2, "end_percent": 1, "dense_blocks": "", "min_tokens": 12288, "extra_tokens": 256, "sink_conditioning": "exact_kv_and_rows", "verbose": true, "model": ["attention_backend", 0]}, "class_type": "BlockSparseAttention"},
      sigma_shift: {"inputs": {"shift_video": 12, "shift_audio": 3, "model": ["block_sparse_attention", 0]}, "class_type": "MiniMaxH3SigmaShift"},
      chunk_feed_forward: {"inputs": {"chunks": 2, "seq_threshold": 4096, "model": ["sigma_shift", 0]}, "class_type": "MiniMaxChunkFeedForward"},
      model_preview_override: {"inputs": {"max_resolution": 1024, "jpeg_quality": 80, "suppress_default_preview": true, "preview_frames": 1024, "preview_fps": 12, "tiny_vae": "taeh3.safetensors", "model": ["chunk_feed_forward", 0], "vae": ["vae_video_loader", 0]}, "class_type": "ModelPreviewOverrideKJ"},
      ksampler_select: {"inputs": {"sampler_name": "euler"}, "class_type": "KSamplerSelect"},
      scheduler: {"inputs": {"scheduler": "simple", "steps": 12, "denoise": 1, "model": ["model_preview_override", 0]}, "class_type": "BasicScheduler"},
      h3_reference_to_video: {"inputs": {"prompt": prompt, "width": width, "height": height, "length": length, "ref_image_size": "max", "clip": ["clip_loader", 0], "vae": ["vae_video_loader", 0], "audio_vae": ["vae_audio_loader", 0]}, "class_type": "MiniMaxH3ReferenceToVideo"},
      negative_zero_out: {"inputs": {"conditioning": ["h3_reference_to_video", 0]}, "class_type": "ConditioningZeroOut"},
      self_lift_sampler: {"inputs": {"seed": seed, "cfg": 1, "transition_step": 6, "lowres_scale": 0.6, "rho": 0, "w_min": 0.5, "w_max": 1, "upscaler_model": "minimax_h3_latent_upscaler_3d_fp16.safetensors", "highres_tiling": true, "upscaler_unload": true, "model": ["model_preview_override", 0], "positive": ["h3_reference_to_video", 0], "negative": ["negative_zero_out", 0], "vae": ["vae_video_loader", 0], "latent_image": ["h3_reference_to_video", 1], "sampler": ["ksampler_select", 0], "sigmas": ["scheduler", 0]}, "class_type": "SelfLiftH3Sampler"},
      vae_decode_video: {"inputs": {"samples": ["self_lift_sampler", 0], "vae": ["vae_video_loader", 0]}, "class_type": "VAEDecode"},
      vae_decode_audio: {"inputs": {"samples": ["self_lift_sampler", 0], "vae": ["vae_audio_loader", 0]}, "class_type": "VAEDecodeAudio"},
      video_combine: {"inputs": {"frame_rate": 24, "loop_count": 0, "filename_prefix": "YZ_H3_", "format": "video/h264-mp4", "pix_fmt": "yuv420p", "crf": 19, "save_metadata": true, "trim_to_audio": false, "pingpong": false, "save_output": true, "images": ["vae_decode_video", 0], "audio": ["vae_decode_audio", 0]}, "class_type": "VHS_VideoCombine"},
    };

    // 两个开关分别控制原工作流的 LoRA；关闭后直接连接上游模型。
    if (!enableLora) {
      delete workflow.lora_dmad;
      workflow.lora_style.inputs.model = ["unet_loader", 0];
    }
    if (!enableStyleLora) {
      const model = workflow.lora_style.inputs.model;
      delete workflow.lora_style;
      workflow.attention_backend.inputs.model = model;
    }

    if (images.length > 9) throw new Error("MiniMax H3 节点最多支持 9 张参考图片");

    for (const [index, dataUrl] of images.entries()) {
      const blob = await toBlob(dataUrl);
      const extension = blob.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
      const filename = await upload(blob, extension);
      const id = `canvas_reference_${index}`;
      workflow[id] = { class_type: "LoadImage", inputs: { image: filename } };
      // ComfyUI API 使用从 0 开始的扁平点号键；提示词里的 Picture 从 1 开始。
      workflow.h3_reference_to_video.inputs[`ref_images.ref_image_${index}`] = [id, 0];
    }

    for (const [index, video] of videos.entries()) {
      const blob = await toBlob(video);
      const filename = await upload(blob, blob.type.split("/")[1]?.split(";")[0] || "mp4");
      const loadId = `canvas_video_${index}`;
      const componentsId = `canvas_video_components_${index}`;
      workflow[loadId] = { class_type: "LoadVideo", inputs: { file: filename } };
      workflow[componentsId] = { class_type: "GetVideoComponents", inputs: { video: [loadId, 0] } };
      workflow.h3_reference_to_video.inputs[`ref_videos.ref_video_${index}`] = [componentsId, 0];
      workflow.h3_reference_to_video.inputs[`ref_video_audios.ref_video_audio_${index}`] = [componentsId, 1];
    }

    for (const [index, audio] of audios.entries()) {
      const blob = await toBlob(audio);
      const filename = await upload(blob, blob.type.split("/")[1]?.split(";")[0] || "wav");
      const id = `canvas_audio_${index}`;
      workflow[id] = { class_type: "LoadAudio", inputs: { audio: filename } };
      workflow.h3_reference_to_video.inputs[`ref_audios.ref_audio_${index}`] = [id, 0];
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
    // VHS_VideoCombine 的视频输出位于 gifs，保留文件名、子目录和存储类型。
    const file = task.outputs?.video_combine?.gifs?.find((item) => item.filename && item.format?.startsWith("video/"))
      || task.outputs?.video_combine?.gifs?.find((item) => item.filename?.toLowerCase().endsWith(".mp4"));
    if (!file?.filename) {
      return task.status?.completed
        ? { status: "failed", error: "ComfyUI 已完成，但 video_combine 节点没有返回视频文件" }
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
