# 玻尔 (Bohrium)

玻尔科学空间作为 Magpie **模型供应商**，不是工具。插件没有官方模型 API 可用，因此仿照 `doubao-work`：操作本机已安装的桌面应用，像人一样新建任务、输入请求、点击发送、读取回复，并把回复作为 OpenAI `chat/completions` 返回给 Magpie。

## 工作方式

- 每次请求在玻尔里创建一个新任务。
- 整段对话（system、user、assistant、tool 结果）被压平成一条任务消息，见 `prompt.mjs`。
- 通过本机 Orca Computer Use 的无障碍树定位“输入框”“发送”和回复文本，不使用屏幕坐标或私有 HTTP 接口。
- 客户端工具以 `<tool_call>` 文本块送入，复用的协议见 `prompt.mjs` / `openai.mjs`。
- 支持流式与非流式 chat completions；一个请求只开一个任务。

## 环境

- 仅 macOS。需要已安装「玻尔·科学空间」并登录。
- 需要 Orca 本机 Computer Use 可用（`/Applications/Orca.app/Contents/Resources/bin/orca`）。
- 可选项：
  - `BOHRIUM_ORCA`：Orca CLI 路径。
  - `BOHRIUM_APP_NAME`：应用无障碍名称，默认 `玻尔·科学空间`。
  - `BOHRIUM_TIMEOUT_MS`：等待回复超时，默认 600000。

## 供应商

 provider id 为 `bohrium-work`，在 Magpie 里显示为“玻尔桌面”。模型包括 `auto` 和 `deepseek-v4.1-flash`。请求模型名可以用 `bohrium-work/<id>`，也可以直接用 `<id>`。

## 边界

- 非官方接口；玻尔更新界面后可能需要更新无障碍元素识别。
- 每次请求都会真实在玻尔创建一个任务并消耗账号额度/光子。
- 会话、文件和登录状态都留在玻尔应用内；插件不读取账号令牌。
- 当前实现只回读可见的普通文本回复，不读取思考链和生成文件。
