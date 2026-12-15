// YZ金鱼 MiniMax H3 图像换人：复制全文到图片模型的「调用脚本」。
// Base URL 填 ComfyUI 地址，API Key 可填 unused（不发送）。
// 参考图最多 9 张，提示词用 <Picture 1>、<Picture 2> 指代，<Picture 1> 是要换进去的人物。
// 换人依赖 <Picture n> 指向，脚本不做提示词扩写，原样送给图像条件化节点。
// 尺寸和张数来自画布，宽高按 32 对齐；画布选自动尺寸且有参考图时由节点按参考图出图。
// 工作流完整嵌入，无需读取本地 JSON；需安装 minimax_h3_image_pruned_bf16、qwen3vl_32b_minimax_h3_int8_convrot 和 minimax_h3_image_vae_fp16。
// 画布提示词为空时使用原工作流 TextBox1 的换人提示词，换成自己的场景描述即可。
// 每次提交使用随机种子，避免同一提示词反复生成相同图片。
async function main(params) {
  const { baseUrl, prompt, images, options, utils } = params;
  const { request, toBlob, toDataUrl, sleep } = utils;
  const defaultPrompt = `A photorealistic full-body photograph of the person from Picture 1 standing center stage in a professional concert venue. Extract the figure from Picture 1 and preserve their exact facial features, hairstyle, clothing, and body proportions unchanged, keeping their identity clearly recognizable as the same person from Picture 1. The figure is cleanly composited into the new scene with their feet resting flat on the wooden stage floor and realistic contact shadows beneath them. Dramatic overhead and side stage spotlights illuminate the person, with a slight atmospheric haze and matching color temperature and shadow direction so the composite looks seamless rather than pasted. The dark auditorium background shows softly blurred audience silhouettes, a nearby microphone stand sits on the stage, and a warm cinematic glow fills the venue. Medium-full shot from an eye-level camera, shallow depth of field, sharp focus on the person, high detail, 4K photorealistic quality`;
  const pollIntervalMs = 5_000;
  const pollTimeoutMs = 30 * 60 * 1000;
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
    if (!uploaded.name) throw new Error("参考图片上传失败：没有返回文件名");
    return uploaded.subfolder ? `${uploaded.subfolder}/${uploaded.name}` : uploaded.name;
  }

  function buildWorkflow(prompt, width, height, seed, references) {
    const workflow = {
      save_image: {"inputs": {"filename_prefix": "image_minimax_h3_image_character_swap", "images": ["vae_decode", 0]}, "class_type": "SaveImage"},
      unet_loader: {"inputs": {"unet_name": "minimax_h3_image_pruned_bf16.safetensors", "weight_dtype": "default"}, "class_type": "UNETLoader"},
      clip_loader: {"inputs": {"clip_name": "qwen3vl_32b_minimax_h3_int8_convrot.safetensors", "type": "minimax", "device": "default"}, "class_type": "CLIPLoader"},
      vae_loader: {"inputs": {"vae_name": "minimax_h3_image_vae_fp16.safetensors"}, "class_type": "VAELoader"},
      image_conditioning: {"inputs": {"prompt": prompt, "width": width, "height": height, "clip": ["clip_loader", 0], "vae": ["vae_loader", 0]}, "class_type": "MiniMaxH3ImageConditioning"},
      negative_zero_out: {"inputs": {"conditioning": ["image_conditioning", 0]}, "class_type": "ConditioningZeroOut"},
      ksampler: {"inputs": {"seed": seed, "steps": 6, "cfg": 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1, "model": ["unet_loader", 0], "positive": ["image_conditioning", 0], "negative": ["negative_zero_out", 0], "latent_image": ["image_conditioning", 1]}, "class_type": "KSampler"},
      vae_decode: {"inputs": {"samples": ["ksampler", 0], "vae": ["vae_loader", 0]}, "class_type": "VAEDecode"},
    };

    // 参考图走 MiniMaxH3ImageConditioning 的 images autogrow；API 键从 0 开始，提示词里仍写 <Picture 1>。
    references.forEach((filename, index) => {
      const id = `reference_image_${index}`;
      workflow[id] = { class_type: "LoadImage", inputs: { image: filename } };
      workflow.image_conditioning.inputs[`images.image_${index}`] = [id, 0];
    });

    return workflow;
  }

  async function submit(prompt, width, height, seed, references) {
    const workflow = buildWorkflow(prompt, width, height, seed, references);
    const created = await call("/prompt", { method: "post", data: { prompt: workflow } });
    if (!created.prompt_id || Object.keys(created.node_errors || {}).length) {
      throw new Error(`ComfyUI 工作流校验失败：${JSON.stringify(created)}`);
    }
    return created.prompt_id;
  }

  async function wait(taskId) {
    const startedAt = Date.now();
    for (;;) {
      const history = await call(`/history/${encodeURIComponent(taskId)}`, { method: "get" });
      const task = history[taskId];
      if (task) {
        const failure = task.status?.messages?.find(([type]) => type === "execution_error" || type === "execution_interrupted");
        if (failure || task.status?.status_str === "error") {
          throw new Error(failure?.[1]?.exception_message || "ComfyUI 工作流执行失败或已中断");
        }
        // save_image 的图片输出位于 images，保留文件名、子目录和存储类型。
        const file = task.outputs?.save_image?.images?.find((item) => item.filename);
        if (file) {
          const search = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder || "", type: file.type || "output" });
          return await toDataUrl(await call(`/view?${search}`, { method: "get", responseType: "blob" }));
        }
        if (task.status?.completed) throw new Error("ComfyUI 已完成，但 save_image 节点没有返回图片文件");
      }
      if (Date.now() - startedAt >= pollTimeoutMs) throw new Error("MiniMax H3 图像换人生成超时");
      await sleep(pollIntervalMs);
    }
  }

  if (images.length > 9) throw new Error("MiniMax H3 图像最多支持 9 张参考图片");

  const pixels = String(options.size || "").match(/^(\d+)x(\d+)$/);
  const align = (value) => Math.max(32, Math.round(value / 32) * 32);
  // 有参考图且画布选自动尺寸时交给节点按 <Picture 1> 的尺寸出图；无参考图时回退 1024。
  const width = pixels ? align(Number(pixels[1])) : images.length ? 0 : 1024;
  const height = pixels ? align(Number(pixels[2])) : images.length ? 0 : 1024;
  const count = Math.max(1, Math.floor(Number(options.count) || 1));
  const text = prompt.trim() || defaultPrompt;

  const references = [];
  for (const dataUrl of images) {
    const blob = await toBlob(dataUrl);
    const extension = blob.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
    references.push(await upload(blob, extension));
  }

  const urls = [];
  for (let index = 0; index < count; index += 1) {
    const seed = Math.floor(Math.random() * 2 ** 48);
    urls.push(await wait(await submit(text, width, height, seed, references)));
  }
  return urls;
}
