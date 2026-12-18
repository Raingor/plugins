// Bohrium Science Space (玻尔·科学空间) as a Magpie model provider.
// No public model API is used: each request drives the installed desktop app
// through Orca Computer Use's accessibility bridge -- open a new task, put the
// request in the composer, press 发送, then read the answer from the app's
// accessibility tree. This mirrors doubao-work's desktop-app provider shape.
import { execFile as nodeExecFile } from "node:child_process"
import { homedir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { completion, sse } from "./openai.mjs"
import { flatten } from "./prompt.mjs"

const execFile = promisify(nodeExecFile)
const ID = "bohrium-work"
const BASE = "https://bohrium.invalid/v1"
const BUNDLE = "com.bohrium.scix"
const CLI = process.env.BOHRIUM_ORCA || "/Applications/Orca.app/Contents/Resources/bin/orca"
const APP = process.env.BOHRIUM_APP_NAME || "玻尔·科学空间"
const DEFAULT_TIMEOUT_MS = Number(process.env.BOHRIUM_TIMEOUT_MS || 10 * 60 * 1000)

const MODELS = {
  auto: { name: "自动" },
  "deepseek-v4.1-flash": { name: "DeepSeek V4.1 Flash 1214" },
}

const json = (status, message, type = "bohrium_error") =>
  new Response(JSON.stringify({ error: { message, type } }), { status, headers: { "Content-Type": "application/json" } })

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason ?? Object.assign(Error("aborted"), { name: "AbortError" }))
  const stop = () => { clearTimeout(t); reject(signal.reason ?? Object.assign(Error("aborted"), { name: "AbortError" })) }
  const t = setTimeout(() => { signal?.removeEventListener?.("abort", stop); resolve() }, ms)
  signal?.addEventListener?.("abort", stop, { once: true })
})

function models(table = MODELS) {
  const out = {}
  for (const [id, m] of Object.entries(table)) out[id] = {
    name: m.name,
    limit: { context: 256000, output: 32768 },
    tool_call: true,
    reasoning: false,
    attachment: false,
    modalities: { input: ["text"], output: ["text"] },
  }
  return out
}

async function run(args, exec) {
  const { stdout } = await exec(CLI, args, { timeout: 60000, maxBuffer: 10 * 1024 * 1024 })
  return String(stdout ?? "")
}

async function state({ exec, windowId, query } = {}) {
  const args = ["computer", "get-app-state", "--app", APP]
  if (windowId) args.push("--window-id", String(windowId))
  if (query) args.push("--query", query)
  args.push("--json")
  let data
  try { data = JSON.parse(await run(args, exec)) }
  catch (e) { throw Object.assign(Error(`无法读取玻尔窗口状态：${e.message}`), { code: "bohrium_ui" }) }
  if (!data.ok) throw Object.assign(Error(data?.error?.message ?? "无法读取玻尔窗口状态"), { code: "bohrium_ui" })
  return data.result
}

async function ensureApp(exec) {
  const list = JSON.parse(await run(["computer", "list-apps", "--json"], exec))
  if (list?.result?.apps?.some((a) => a.bundleId === BUNDLE)) return
  try { await execFile("/usr/bin/open", ["-b", BUNDLE], { timeout: 10000 }) }
  catch (e) { throw Object.assign(Error(`无法打开玻尔科学空间：${e?.message ?? e}`), { code: "app_launch_failed" }) }
  for (let i = 0; i < 40; i++) {
    await sleep(500)
    const after = JSON.parse(await run(["computer", "list-apps", "--json"], exec))
    if (after?.result?.apps?.some((a) => a.bundleId === BUNDLE)) return
  }
  throw Object.assign(Error("玻尔科学空间没有在限定时间内打开。"), { code: "app_launch_failed" })
}

const idx = (line) => { const m = String(line ?? "").match(/^\s*(\d+)\s/); return m ? Number(m[1]) : -1 }
const disabled = (line) => /button \(disabled\)/.test(String(line ?? ""))
const findLine = (tree, test) => String(tree ?? "").split("\n").find(test) || ""

async function act(exec, command, flags, { windowId, restore = false } = {}) {
  const args = ["computer", command, "--app", APP]
  if (windowId) args.push("--window-id", String(windowId))
  if (restore) args.push("--restore-window")
  args.push("--no-screenshot", "--json", ...flags)
  const result = JSON.parse(await run(args, exec))
  if (!result.ok) throw Object.assign(Error(result?.error?.message ?? `${command} 失败`), { code: "bohrium_ui", detail: result?.error })
  return result.result
}

async function composer(exec, windowId) {
  const r = await state({ exec, windowId })
  const line = findLine(r.snapshot.treeText, (l) => l.includes("text entry area (settable)"))
  return { windowId: windowId || r.snapshot.window?.id, line, index: idx(line), value: line.replace(/^.*text entry area \(settable\)\s*/, "") }
}

async function newTask(exec) {
  const r = await state({ exec })
  const line = findLine(r.snapshot.treeText, (l) => l.includes("button 新任务"))
  if (idx(line) >= 0) await act(exec, "click", ["--element-index", String(idx(line))], { windowId: r.snapshot.window?.id })
  for (let i = 0; i < 20; i++) {
    await sleep(250)
    const s = await composer(exec)
    if (s.index >= 0) return s
  }
  throw Object.assign(Error("找不到玻尔任务输入框。"), { code: "bohrium_ui" })
}

async function fill(exec, prompt, signal) {
  let s = await newTask(exec)
  // Click with --restore-window so the webview receives a real focus; a
  // background set-value is ignored by Bohrium's React composer.
  await act(exec, "click", ["--element-index", String(s.index)], { windowId: s.windowId, restore: true })
  signal?.throwIfAborted()
  await act(exec, "hotkey", ["--key", "cmd+a"], { windowId: s.windowId, restore: true })
  signal?.throwIfAborted()
  await act(exec, "type-text", ["--text", prompt], { windowId: s.windowId, restore: true })
  s = await composer(exec, s.windowId)
  if (!s.value.includes(prompt.slice(0, 12))) throw Object.assign(Error("任务没有写入玻尔输入框。"), { code: "bohrium_ui" })
  return s
}

async function pressSend(exec, windowId, signal) {
  for (let i = 0; i < 20; i++) {
    const r = await state({ exec, windowId, query: "发送" })
    const line = findLine(r.snapshot.treeText, (l) => l.includes("button 发送") || l.includes("button (disabled) 发送"))
    if (line && !disabled(line)) {
      await act(exec, "click", ["--element-index", String(idx(line))], { windowId })
      return
    }
    signal?.throwIfAborted()
    await sleep(250)
  }
  throw Object.assign(Error("玻尔发送按钮没有启用。"), { code: "bohrium_ui" })
}

// The completed turn shows the user's text and the assistant's text as
// "text ..." rows. Only take assistant rows after a 生成/用时/copy marker.
function replyOf(tree, promptPrefix = "") {
  const lines = String(tree).split("\n")
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const label = lines[i].match(/^\s*\d+\s+text\s+(.*)$/)
    if (!label) continue
    const value = label[1].trim()
    if (!value || /试试这些科研问题|继续补充或修改要求|内容由 AI 生成|text entry area/.test(lines[i])) continue
    if (/^\d{1,2}:\d{2}$/.test(value) || /^共消耗|^消耗$/.test(value) || /^上下文已使用/.test(value)) continue
    if (/^(DeepSeek|SciMaster|BioMaster|PharmMaster|MatMaster)/.test(value)) continue
    if (/^\d+$/.test(value) && /消耗/.test(lines[i - 1] ?? "")) continue
    if (promptPrefix && value.includes(promptPrefix)) continue
    out.push(value)
  }
  return out.join("\n").trim()
}

async function ask(prompt, { model, signal, onUpdate = () => {}, timeout = DEFAULT_TIMEOUT_MS, exec = execFile } = {}) {
  signal?.throwIfAborted()
  await ensureApp(exec)
  const s = await fill(exec, prompt, signal)
  await pressSend(exec, s.windowId, signal)
  const until = Date.now() + timeout
  let last = ""
  let unchanged = 0
  while (Date.now() < until) {
    signal?.throwIfAborted()
    await sleep(1000, signal)
    const r = await state({ exec, windowId: s.windowId })
    const reply = replyOf(r.snapshot.treeText, prompt.slice(0, 12))
    if (reply && reply !== last) { last = reply; unchanged = 0; onUpdate({ text: reply, reasoning: "" }) }
    else if (reply) unchanged++
    const sendLine = findLine(r.snapshot.treeText, (l) => l.includes("button 发送") || l.includes("button (disabled) 发送"))
    if (last && (unchanged >= 3 || (sendLine && !disabled(sendLine)))) return { text: last, reasoning: "" }
  }
  throw Object.assign(Error("等待玻尔回复超时。"), { code: "bohrium_timeout" })
}

function createPlugin({ askImpl = ask, table = MODELS, newId, exec = execFile } = {}) {
  const id = newId || (() => "chatcmpl-" + Math.random().toString(36).slice(2))
  const failed = (e) => {
    if (e?.name === "AbortError" || e?.name === "TimeoutError") throw e
    const status = String(e?.code ?? "").startsWith("app_") ? 503 : 502
    return json(status, String(e?.message ?? e), e?.code ?? "bohrium_error")
  }
  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[ID] ??= { name: "玻尔", npm: "@ai-sdk/openai-compatible", api: BASE }
      cfg.provider[ID].models = { ...models(table), ...(cfg.provider[ID].models ?? {}) }
    },
    provider: { id: ID, async models() { return models(table) } },
    auth: {
      provider: ID,
      maxConcurrency: 1,
      methods: [{
        type: "oauth", label: "在玻尔窗口中登录",
        authorize: async () => ({
          url: "", method: "auto",
          instructions: "请先打开并登录玻尔科学空间；插件通过本机已登录窗口调用。",
          callback: async () => {
            try { await ensureApp(exec); return { type: "success", access: "bohrium-desktop", refresh: "", expires: 0, accountId: "玻尔桌面应用", name: "玻尔" } }
            catch (e) { return { type: "failed", error: String(e?.message ?? e) } }
          },
        }),
      }],
      loader: async () => ({
        baseURL: BASE,
        apiKey: "bohrium-desktop",
        async fetch(input, init = {}) {
          const request = input instanceof Request ? new Request(input, init) : null
          const url = new URL(request ? request.url : String(input))
          if (url.origin !== new URL(BASE).origin || (request ? request.method : init.method ?? "GET") !== "POST" || !url.pathname.endsWith("/chat/completions"))
            return json(404, "玻尔供应商只提供 chat/completions。", "not_found")
          let body
          try { body = JSON.parse(request ? await request.text() : typeof init.body === "string" ? init.body : await new Response(init.body).text()) }
          catch { return json(400, "请求不是 JSON。", "invalid_request_error") }
          const model = String(body.model ?? "auto").replace(/^bohrium-work\//, "")
          if (!models(table)[model]) return json(404, `没有模型 ${model}。`, "model_not_found")
          const prompt = flatten(body)
          const signal = request ? request.signal : init.signal
          const promptTokens = Math.max(1, Math.ceil(prompt.length / 3))
          const askWith = (onUpdate, sig) => askImpl(prompt, { model, signal: sig ?? signal, exec, onUpdate })
          try {
            if (body.stream) return await sse({ id: id(), model, signal, newId: id, promptTokens: () => promptTokens, ask: askWith })
            const final = await askWith(() => {}, signal)
            return Response.json(completion({ id: id(), model, final, promptTokens: () => promptTokens, newId: id }))
          } catch (e) { return failed(e) }
        },
      }),
    },
  }
}

export default async function BohriumProvider() { return createPlugin() }
