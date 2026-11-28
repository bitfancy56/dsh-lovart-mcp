# dsh-lovart-mcp

在 DeepSeek Harness 里使用 Lovart：登录一次，就能在对话中生成图片和视频。

## 安装

在 DSH 的插件页搜索 `dsh-lovart-mcp` 安装，或者：

```bash
dsh plugin install dsh-lovart-mcp
```

## 登录

1. 打开插件页里的 **dsh-lovart-mcp**，会看到账号面板。
2. 在账号卡片上点 **登录**。
3. 浏览器会打开 Lovart 授权页，选择你的账号并点「允许」。
4. 回到对话就能用了。

需要再加账号时，在面板的「新增账号」里填一个 id（例如 `c`）点 **添加账号**，再点新卡片上的 **登录**，用另一个 Lovart 号重复上面的授权。不用的号在卡片上点 **移除** 即可（会清掉本机令牌）。

## 使用

直接说需求即可，例如「用 lovart-a 生成一张 1K 的插画」。对应工具名是 `mcp__lovart-a__generate_image`。

| 想做的事 | 工具 |
|---|---|
| 生成图片或视频 | `lovart_generate` |
| 取回产物（图片 / 视频 URL） | `lovart_task` |
| 先看会用多少积分 | `lovart_quote` |
| 查支持的模型 | `lovart_catalog` |
| 改图、放大、抠图、分层、上传、查任务、管项目 | `lovart_tool` |
| 看账号状态与余额 | 面板，或 `lovart_status` |
| 看项目、模型权限、任务与素材记录 | `lovart_account` |
| 添加 / 移除账号 | 面板的「新增账号」与卡片上的「移除」，或 `lovart_add_account` / `lovart_remove_account` |
| 设置代理 | `lovart_set_proxy` |
| 开关模型与能力 | 面板的「模型与能力」，或 `lovart_switch` / `lovart_switches` |
| 导出 / 导入登录 | 面板按钮，或 `lovart_export_credential` / `lovart_import_credential` |
| 导出 / 导入任务与素材记录 | 面板按钮，或 `lovart_export_state` / `lovart_import_state` |

提交生成前会先给出积分报价，确认后才执行。

## 生成模式

`lovart_generate` 会自己判断模式，返回里的 `mode` 会告诉你用的是哪一种：

| 模式 | 怎么触发 | 说明 |
| --- | --- | --- |
| 文生图 | 只给 prompt | 默认 1K Relax 模型，通常 0 积分 |
| 参考图生图 | `ref_images` | 传 `count` 可以一次出多张 |
| 文生视频 | prompt + `duration` | 视频模型多为会员专属，先用 `lovart_quote` 看积分 |
| 首帧生视频 | `first_frame` | 首帧用 Lovart 托管的 URL |
| 首尾帧生视频 | `first_frame` + `last_frame` | 只在支持首尾帧的模型上有效 |
| 参考图 / 参考视频生视频 | `ref_images` / `ref_video` | 参考视频用于跟随运动 |

**参考图必须由 Lovart 托管。** 本地截图、关键帧先 `lovart_tool(tool:"upload_asset")` 上传，拿到 URL 再传进来；直接传外部链接会被网关以 `InvalidParameter.FormatUnsupported` 拒绝。插件会对非 lovart.ai 的链接给出提示。

生成是异步的：`lovart_generate` 只负责提交，返回 `task_ids`。要产物就再调 `lovart_task(task_ids: "...", wait: "true")`，它会轮询到完成，并把最终的图片或视频 URL 直接给你。传 `project_id` 可以把结果放进已有项目。

## 费用

生成前先 `lovart_quote`：已知价格直接给数字，未公开的会要求确认。下面这些是本机实测过的：

| 项目 | 积分 |
| --- | --- |
| Nano Banana 2 1K 图（Relax 通道） | 0 |
| GPT Image 2 2048×2048 | 12 |
| Wan 2.5 5 秒 720p | 25 |
| Kling 4.0 Flash 5 秒 720p | 45 |
| Seedance 2.0 Mini 5 秒 720p | 50 |
| Seedance 2.0 Fast 5 秒 720p | 70 |
| Seedance 2.0 5 秒 720p / 1080p | 90 / 250 |
| Seedance 2.5 Flash 5 秒 720p（含音频） | 101 |
| Hailuo 02 6 秒 768P（文生视频） | 12 |
| Vidu Q1 5 秒 1080p（参考图生视频，需 `images`） | 28 |
| 放大 / 矢量化 / 分层 / 改图 | 4 / 9 / 5 / 17 |

按 Pro 月付折算，1 积分约 $0.0082。其他模型的价格 Lovart 没有公开，插件会在花分前把估算和「需要确认」一起给你。

## 模型与能力

面板底部有一块「模型与能力」，分两部分：

- **能力**：只列会花钱的两组，「生成」和「编辑」。其余能力（素材、项目、任务、模型目录、账户、评估）保持常开，不放进面板。
- **模型**：按类型分组，「图片」「视频」「图片编辑」「视频编辑」。Lovart 目前没有 3D 模型，所以没有 3D 这一组。

- 点组里的名字 = 单独开关这一项
- 点「关闭整组」= 一次关掉整组

关掉的能力会从 DSH 的工具列表里消失（连 `mcp__lovart-a__*` 这样的原始工具也没有了），关掉的模型不能用于生成。所有开关都写进插件配置，重启后保留。也可以用 `lovart_switch` 切换、`lovart_switches` 查看当前状态。

## 网络

连不上 Lovart 时，在面板的「代理」填 HTTP 代理地址并保存，或：

```
lovart_set_proxy("http://127.0.0.1:7890")
```

留空即恢复直连。

## 安全

- 插件不显示、不打印令牌，登录信息存在 DSH 凭据里。
- 登录全程在浏览器完成，插件不需要你的密码或验证码。
- 导出的凭据包等于该账号的控制权，只给自己、分开渠道传输，用完及时删除。
- 任务与素材记录里只有任务 ID、状态和产物链接，不含令牌，可以随便传。

开发与实现说明见仓库里的 `DEVELOPING.md`。