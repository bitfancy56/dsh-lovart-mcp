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

## 模型与能力

面板底部有一块「模型与能力」：能力按生成、编辑、素材、项目、任务、模型目录、账户、评估分组，模型按厂商（openai、vertex、seedance……）分组。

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