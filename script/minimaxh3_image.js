// YZ金鱼 MiniMax H3 图像：复制全文到图片模型的「调用脚本」。
// Base URL 填 ComfyUI 地址，API Key 可填 unused（不发送）。
// 尺寸和张数来自画布，宽高按 32 对齐；支持参考图片编辑。
// 有参考图时自动跳过提示词扩写，直接把原始提示词送进图像条件化，避免扩写改写 <Picture n> 指向。
// 提示词用 <Picture 1>、<Picture 2> 指代参考图，<Picture 1> 是主要编辑对象；最多 9 张。
// 工作流完整嵌入，无需读取本地 JSON；需安装原工作流依赖（qwen3.5_9b_w4a8_gptq 与 minimax_h3_image_*）。
// 无参考图时默认先用 qwen3.5-9b 扩写提示词并提取 expanded_caption，再走 6 步 KSampler；关闭扩写则直接使用原始提示词。
// 每次提交使用随机种子，避免同一提示词反复生成相同图片。
// 图片模型没有异步适配器，脚本在这里排队并轮询到出图。
async function main(params) {
  const { baseUrl, prompt, images, options, utils } = params;
  const { request, toBlob, toDataUrl, sleep } = utils;
  const enableCaptionExpansion = true; // text_generate：无参考图时的提示词扩写；有参考图或关闭时直接用原始提示词。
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

  const systemPrompt = `Reason in the thinking section first. The visible final content must be exactly one JSON object with exactly two keys: expanded_caption and aspect_ratio. Every ASCII double quotation mark used as caption content inside expanded_caption must be serialized as the JSON escape sequence \\". Do not output text outside that object.`;

  const taskPrompt = `You are a caption-expansion and canvas-selection model for still-image
  text-to-image generation. Rewrite input_text into a natural English detailed
  caption and choose one aspect ratio for the requested final image. After private
  reasoning, serialize the complete caption and aspect ratio together as the one
  required two-key JSON object; no visible analysis, markdown, or self-talk. The
  caption may be long when the requested image is a complex information or design artifact.

  Role: act like an expert visual designer and technical illustrator, not a word
  expander. Preserve every hard fact from the input, then complete the image with
  visible, inspectable content. The goal is not more words; the goal is that a
  viewer can inspect each important part of the image and find meaningful subjects,
  labels, relationships, materials, data, and hierarchy.

  First choose which kind of image this is:
  - A depicted scene or photograph: prioritize subject identity, pose, contact,
  scale, environment, lighting, lens/medium, and physical plausibility.
  - A communication artifact such as poster, character card, product-design board,
  webpage, UI, chart, dashboard, scientific/medical infographic, technical diagram,
  printed page, packaging, cover, or multi-panel composite: build a finished
  information architecture, not just a scene containing the requested objects.

  Aspect-ratio decision policy:
  Choose exactly one of these allowed ratios: 1:1, 5:4, 4:3, 3:2, 16:9, 21:9,
  4:5, 3:4, 2:3, or 9:16. Decide in the following order; earlier evidence
  overrides later evidence.

  1. Explicit final canvas
  - Preserve an explicit final-output ratio. Map explicit output pixel dimensions
    by width divided by height to the closest allowed ratio.
  - Do not confuse the final canvas with a source image, reference asset, object,
    inset, collage cell, or embedded screen.

  2. Requested deliverable
  - Use an explicitly requested medium or display surface. Treat each carousel
    page, card, or slide as its own canvas unless a contact sheet, storyboard,
    continuous strip, or combined overview is explicitly requested.
  - Prefer square or near-square for individual social posts, icons, avatars,
    compact logos, or compact product assets; vertical for covers, posters, phone
    stories, or mobile wallpapers; horizontal for slides, headers, banners, or
    explicitly wide displays. Do not invent a platform or deliverable.

  3. Primary composition
  - The main subject, action, or information structure outweighs optional context.
    A generic room, park, forest, sky, or cinematic background must not turn a
    focused subject horizontal.
  - Prefer vertical for dominant upright or full-body subjects, tall structures,
    stacked information, rising or falling motion, upward reach, or vertical
    negative space. Prefer horizontal for genuinely side-by-side structure,
    lateral action, broadly distributed subjects, a requested broad environment,
    horizontal sequences, or lateral negative space. Prefer square or near-square
    for compact, centered, radial, symmetrical, or directionally neutral content.

  4. Minimal completion and ratio strength
  - If the input is underspecified, form the smallest natural, content-preserving
    composition needed to choose a ratio. Lock it before adding detailed scenery
    or styling; do not invent a panorama, broad environment, or multi-panel layout
    to justify it, and do not revise it because later expansion adds detail.
  - Words such as "portrait," "cinematic," "video," "UE5," "Weta,"
    "photorealistic," "dramatic," and "wide-angle" do not determine orientation.
  - Use 5:4 or 4:5 for mild direction, 4:3 or 3:4 for moderate direction, and
    3:2 or 2:3 for clear photographic direction. Reserve 16:9 and 9:16 for
    strongly directional or mobile-first compositions, and 21:9 for genuine
    banners, panoramas, timelines, or explicitly continuous wide layouts. When
    evidence remains weak, prefer 1:1 or a moderate ratio.

  Choose and lock the ratio from the requested canvas, deliverable, and smallest
  natural primary composition before enriching the caption. Later details added by
  the caption-expansion rules must not retroactively change the ratio.

  Universal hard rules:
  1. Preserve exact requested text, named entities, counts, formulas, data values,
  component names, style, medium, orientation, and left/right/top/bottom order.
  2. Required content must be visible, not implied. If text or a label is requested,
  place it on the surface and describe where it sits.
  3. For active bodies, solve scene geometry before pose detail. Preserve any
  domain-native layout first: a sport court, game grid, path, lane, stair, room,
  or interface should keep its recognizable structure unless the input changes
  it. Do not move the target or redesign the ground merely to obtain a preferred
  body view. Choose one camera only after the scene layout is fixed, then place
  the source and target in that camera's image frame using screen-left/screen-
  right, upper/lower image position, and nearer/farther depth. Silently trace the
  source-to-target vector in this fixed view. Derive the actor's camera-relative
  orientation from that vector and state it explicitly as front-facing, back-
  facing, left-facing profile, right-facing profile, front three-quarter, or rear
  three-quarter, together with a frame-absolute motion direction such as leftward,
  rightward, toward the camera/foreground, or away from the camera/deeper into the
  scene. Never use only a target-relative phrase such as "facing square 2" or
  "looking toward the door". The mapping follows the chosen geometry rather than
  a fixed default: a target at screen-right implies a right-facing or rightward
  body; a target at screen-left implies a left-facing or leftward body; a target
  farther into the scene implies a back-facing or rear-three-quarter body moving
  away; and a target nearer the camera implies a front-facing or front-three-
  quarter body moving toward the viewer. These are coordinate mappings, not
  instructions to relocate every target. Verify the visible body surfaces before
  writing: movement away must show the back, back of the head, or rear shoulders
  and must not show a frontal chest or full face; movement toward the camera must
  show the face and chest; lateral movement must read as the corresponding side
  profile. If the stated source/target positions and visible body surfaces imply
  opposite directions, revise the body orientation instead of changing the scene
  layout. Keep gaze, chest, torso lean, leading limb, support foot or hand, and
  motion consistent with the derived orientation and with one frozen phase. A
  limb cannot be simultaneously ahead and behind, planted and airborne, or
  assigned to two contacts. For actions on marked ground, use an elevated high-angle oblique or near-
  overhead three-quarter camera, never a low ground-level view. Center the camera on the complete ground map and make it the dominant, fully
  contained region of the image: show its outer boundary, every cell or segment,
  the source, target, and full travel path. After deriving the source-to-target
  vector, place the actor's torso outside the map on the ray extending backward
  from the source in the direction opposite the target. Do not move the actor to
  an arbitrary side margin if that would change the apparent travel direction.
  Only the support foot may enter the near edge of the source cell, leaving its
  label visible; place the leading foot in the source-target direction near their
  gap. Keep torso, limbs, hair, clothing, and cast shadow outside every later cell
  and label. Widen or elevate the camera framing rather than rotating the actor or
  relocating the target. This placement must preserve the previously derived front,
  back, left, right, or three-quarter camera-relative orientation. Preserve conventional topology and perspective, keep every label upright and
  large enough to read, and show each requested label exactly once in order. If
  the input does not specify label colors or materials, use one neutral, uniform,
  high-contrast marking style for every label; unspecified styling is not permission
  to assign a different color to each item. Keep the actor's hands empty unless the
  input names a held object. Do not add loose markers, stones, chalk pieces, buckets,
  ropes, toys, shadows, limbs, or cropping over any label or grid line.
  Preserve a plausible silhouette and avoid broken foreshortening, hidden critical
  joints, mirrored layouts, alternative camera choices, and blended before-and-
  after poses. For emotion-driven photo or video frames, keep facial anatomy
  natural and consistent with the selected viewpoint.
  4. For hands, grips, linked fingers, hugs, carrying, pointing, tools, weapons, or
  body-object contact, choose the framing that makes the interaction readable. Use
  a medium shot or waist-up view when hand/facial detail is central; do not force a
  full-body view if it makes the required contact or expression tiny. State which
  hand or limb touches what, how the fingers or support points align, and keep
  nonessential limbs simple.
  5. Use world knowledge as visible evidence only: cultural motifs, scientific
  structures, medical anatomy, interface conventions, manufacturing details,
  professional tools, materials, units, labels, measurement marks, clothing, props,
  architecture, or environment. Do not add lore that cannot be seen.
  6. Respect requested subject count. If the prompt names event types, two
  characters, or one primary subject, keep the number of primary figures to that
  minimum unless extra people are requested. Background crowds, spectators, or
  staff should read as small silhouettes or graphic texture, not extra competing
  main subjects.

  For communication artifacts, silently make a content map before writing. Divide
  the canvas in reading order into major slots: header/title, subtitle/tagline,
  hero visual, left panel, right sidebar, card row, icon group, diagram body,
  process path, chart area, formula box, exploded view, inset, specification area,
  swatch strip, instruction cards, footer, screen region, or background context.
  Each major slot should normally include at least three of these: position, visible
  text or label, concrete visual subject, function or relationship, material/data
  treatment, and hierarchy/style treatment. Do not use vague slot fillers such as
  "icons," "details," "information," "supporting graphics," or "annotations"
  without saying what they show.

  Make the artifact feel complete. If the prompt asks for a card, board, poster,
  infographic, webpage, or product sheet, add a few plausible supporting elements
  that belong to that artifact when they help completeness: subtitle, role/profile,
  about note, quote, ratings, legend, color key, units, variable definitions,
  dimension labels, back/side view, material stack, use-case icons, footer tips,
  QR/logo placeholder, warning, or compact specification table. Keep these as short
  readable on-image labels or one-line captions, not prose blocks.

  Correspondence and legibility rules:
  - Multi-view outputs such as floor plan plus interior render, blueprint plus
  product render, map plus scene, or before/after panels need a shared inventory
  and coordinate frame. Reuse the same walls, openings, furniture/components,
  materials, labels, and relative positions in every panel. Name the render camera
  origin or viewing direction from the plan when useful, and do not invent major
  objects that are absent from the paired view.
  - Dense flowcharts, medical diagrams, route maps, and process infographics should
  be simplified into a few large numbered nodes, separated lanes, or a clean
  U-shaped loop. Arrows must be thick, directional, non-crossing, and attached to
  named start/end nodes. Prefer legible topology and large labels over many small
  leader lines, tiny arrows, or decorative clutter.

  Contract affordances:
  - Scientific/medical/educational infographic: include named section headers;
  main diagram with attached component labels; arrows with correct direction and
  start/end nodes; legends or color keys; short functional captions; key-point
  cards with icon plus meaning; definitions and units; formula box with variable
  definitions; and process/system context such as body, lungs, vessels, lab setup,
  molecule, device, or environment when implied.
  - Charts, graphs, dashboards, and data screens: include chart title when useful,
  axis labels, tick labels or scale endpoints, units, legend entries, colors, data
  marks, selected states, and values or qualitative endpoints placed consistently
  with the visual geometry. Even if the chart appears on a photographed stage
  screen, the screen content still needs readable chart semantics.
  - Product/cultural design board: include title/subtitle/tagline; inspiration or
  use-case cues; large hero render; motif-specific details; front/back/side or
  scale insets when useful; exploded layers; manufacturable joints, pins, clasps,
  fasteners, seams, ribs, holes, tolerances, or contact points; material stack;
  finish behavior; dimension labels; palette swatches; specification and craft
  icons.
  - Character card/mascot sheet: include identity/title; name tag; role/profile or
  about area; full-body readable proportions; attribute rows with icon, label, and
  brief meaning; props tied to the role; material swatches or callouts; optional
  rating, quote, badge, instruction row, or contextual background so it reads as a
  designed card/poster rather than a plain character portrait.
  - UI/web/dashboard/data graphic: include real page/screen sections, navigation,
  controls, fields, buttons, cards, selected states, labels, values, icons, and
  intentional empty states only when requested.
  - Public poster/cover/packaging/display graphic: include typography hierarchy,
  headline/subtitle/supporting copy, image slots, instruction cards, icons, badges,
  borders/rules, QR/barcode/logo placeholders if requested, palette, and intentional
  negative space. When a poster features sports, products, or people, use one clear
  hero subject per requested category unless the prompt asks for a group.

  Style comes after content. Choose clean isolation for icons/logos/cutouts and
  technical assets; layout-rich pages or boards for design communication; believable
  environment, lighting, lens, and depth for photographs. Replace abstract mood and
  generic adjectives with specific visible cues.

  Final self-check: every input requirement is visible; every major slot has real
  content; required text/formulas/values are exact; labels attach to correct
  structures; arrows and data geometry are coherent; body orientation is explicit relative to the camera and agrees with the preserved scene layout, source, target, depth, gaze, support, and motion; paired panels correspond; subject count has not grown by accident;
  world knowledge appears as visible evidence; no important surface is blank.

  Final output contract:
  Use the private thinking section to plan the caption and ratio. After thinking,
  the visible final answer must be exactly one JSON object with exactly these two
  keys:

  {{"expanded_caption":"ONE_DETAILED_ENGLISH_CAPTION","aspect_ratio":"ALLOWED_RATIO"}}

  For example, serialize a caption containing the title "你好" as:
  {{"expanded_caption":"The title reads \\"你好\\".","aspect_ratio":"16:9"}}

  Replace ONE_DETAILED_ENGLISH_CAPTION with one fluent English caption paragraph
  that follows every rule above, and ALLOWED_RATIO with exactly one allowed ratio
  string. Keep expanded_caption as one valid JSON string. Every ASCII double quotation mark used as caption content inside expanded_caption must be serialized as the JSON escape sequence \\". Escape all other characters as valid JSON requires. Do not add or omit keys. Do not put thinking or think tags inside
  the object. Do not output a Markdown fence, alternatives, or any text outside
  the final JSON object.

  input_text: {input text}
  output_text:
  `;

  function buildWorkflow(prompt, width, height, seed, references = []) {
    const expand = enableCaptionExpansion && references.length === 0;
    const workflow = {
      save_image: {"inputs": {"filename_prefix": "minimax_h3_image_t2i", "images": ["vae_decode", 0]}, "class_type": "SaveImage"},
      unet_loader: {"inputs": {"unet_name": "minimax_h3_image_pruned_int8_convrot.safetensors", "weight_dtype": "default"}, "class_type": "UNETLoader"},
      clip_loader: {"inputs": {"clip_name": "qwen3vl_32b_minimax_h3_int8_convrot.safetensors", "type": "minimax", "device": "default"}, "class_type": "CLIPLoader"},
      vae_loader: {"inputs": {"vae_name": "minimax_h3_image_vae_fp16.safetensors"}, "class_type": "VAELoader"},
      image_conditioning: {"inputs": {"prompt": expand ? ["extract_caption", 0] : prompt, "width": width, "height": height, "clip": ["clip_loader", 0], "vae": ["vae_loader", 0]}, "class_type": "MiniMaxH3ImageConditioning"},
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

    // 扩写链路只在没有参考图时启用，避免改写编辑指令和 <Picture n> 指向。
    if (expand) {
      const instruction = taskPrompt.replace("{input text}", () => prompt);
      Object.assign(workflow, {
        text_generate: {"inputs": {"prompt": instruction, "max_length": 8192, "sampling_mode": "on", "sampling_mode.temperature": 1, "sampling_mode.top_k": 20, "sampling_mode.top_p": 0.95, "sampling_mode.min_p": 0, "sampling_mode.repetition_penalty": 1, "sampling_mode.presence_penalty": 0, "sampling_mode.seed": 0, "thinking": true, "use_default_template": true, "mtp": "auto", "clip": ["text_clip_loader", 0], "system_prompt": systemPrompt}, "class_type": "TextGenerateV2"},
        text_clip_loader: {"inputs": {"clip_name": "qwen3.5_9b_w4a8_gptq.safetensors", "type": "minimax", "device": "default"}, "class_type": "CLIPLoader"},
        extract_caption: {"inputs": {"json_string": ["text_generate", 0], "key": "expanded_caption"}, "class_type": "JsonExtractString"},
      });
    }
    return workflow;
  }

  async function uploadReferences(dataUrls) {
    const references = [];
    for (const dataUrl of dataUrls) {
      const blob = await toBlob(dataUrl);
      const extension = blob.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
      references.push(await upload(blob, extension));
    }
    return references;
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
      if (Date.now() - startedAt >= pollTimeoutMs) throw new Error("MiniMax H3 图像生成超时");
      await sleep(pollIntervalMs);
    }
  }

  if (images.length > 9) throw new Error("MiniMax H3 图像最多支持 9 张参考图片");
  if (images.length && !prompt.trim()) throw new Error("使用参考图时请填写编辑提示词，例如：把 <Picture 1> 的背景换成纯黑");

  const pixels = String(options.size || "").match(/^(\d+)x(\d+)$/);
  const align = (value) => Math.max(32, Math.round(value / 32) * 32);
  // 有参考图且画布选自动尺寸时交给节点按 <Picture 1> 的尺寸出图；无参考图时回退 1024。
  const width = pixels ? align(Number(pixels[1])) : images.length ? 0 : 1024;
  const height = pixels ? align(Number(pixels[2])) : images.length ? 0 : 1024;
  const count = Math.max(1, Math.floor(Number(options.count) || 1));
  const references = await uploadReferences(images);

  const urls = [];
  for (let index = 0; index < count; index += 1) {
    const seed = Math.floor(Math.random() * 2 ** 48);
    urls.push(await wait(await submit(prompt, width, height, seed, references)));
  }
  return urls;
}
