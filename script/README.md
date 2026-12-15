# MiniMax H3 与 ComfyUI

在设置中添加 ComfyUI 渠道，服务地址填 ComfyUI 根地址，按模型类型新建自定义调用方式，粘贴一个完整的 JS 文件并保存，再将它选为模型的调用方式。脚本通过 utils.request 访问工作流，不发送渠道密钥。运行前请确认节点和模型文件与本地环境一致。

- 图像使用 minimaxh3_image.js，有参考图时跳过扩写。换人使用 minimaxh3_image_character_swap.js，空提示词沿用工作流默认值。用 <Picture 1> 至 <Picture 9> 指代参考图。
- 视频使用 minimaxh3_video.js。保留另外两个工作流版本 minimaxh3_save_video.js 和 minimaxh3_yz.js，按所装模型和输出节点选择。支持图片、视频、音频输入，YZ 版本的两个 LoRA 可单独开关。
- 视频首次调用返回任务 ID，恢复时 main 收到 taskId，只查询原任务。脚本沿用视频每 10 秒查询、最长 24 小时，图像每 5 秒查询、最长 30 分钟。取消或超时不会主动删除 ComfyUI 队列中的任务。

在仓库根目录运行 pnpm install 后可用 ./start.sh 启动本地版，纯 Web 用 pnpm dev:web。运行 node --import tsx --test packages/model-runtime/tests/h3.test.mjs 可在不连接模型的情况下核对协议。
