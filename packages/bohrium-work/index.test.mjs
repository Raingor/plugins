import test from "node:test"
import assert from "node:assert/strict"
import { default as BohriumProvider } from "./index.mjs"
import { flatten } from "./prompt.mjs"
import { readFileSync } from "node:fs"

test("configured as a provider, not a tool", async () => {
  const plugin = await BohriumProvider()
  assert.equal(plugin.provider.id, "bohrium-work")
  assert.equal(plugin.auth.provider, "bohrium-work")
  assert.equal(plugin.tool, undefined)
  const cfg = {}
  await plugin.config(cfg)
  assert.equal(cfg.provider["bohrium-work"].name, "玻尔")
  assert.ok(cfg.provider["bohrium-work"].models.auto)
})

test("known models and chat request shape", async () => {
  const plugin = await BohriumProvider()
  const cfg = {}
  await plugin.config(cfg)
  assert.ok(cfg.provider["bohrium-work"].models.auto)
  assert.ok(cfg.provider["bohrium-work"].models["deepseek-v4.1-flash"])
  assert.ok(flatten({ messages: [{ role: "user", content: "hello" }] }).includes("hello"))
})

test("rejects unknown models and non-chat routes", async () => {
  const plugin = await BohriumProvider()
  const loader = await plugin.auth.loader()
  let res = await loader.fetch("https://bohrium.invalid/v1/models", { method: "GET" })
  assert.equal(res.status, 404)
  res = await loader.fetch("https://bohrium.invalid/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "missing", messages: [] }),
  })
  assert.equal(res.status, 404)
})

test("flatten preserves the whole request in one task", () => {
  const text = flatten({ messages: [
    { role: "system", content: "be brief" },
    { role: "user", content: "question" },
    { role: "assistant", content: "draft" },
    { role: "tool", content: "result" },
  ] })
  assert.match(text, /be brief/)
  assert.match(text, /\[user\][\s\S]*question/)
  assert.match(text, /\[assistant\][\s\S]*draft/)
  assert.match(text, /\[tool result\][\s\S]*result/)
})
