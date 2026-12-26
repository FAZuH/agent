/**
 * Source-level guards for the Prompt settings slice. Unit mocks of the RPC
 * object cannot see a missing contract method, tab, or wrapper forward, so
 * these read the sources directly. Every assertion below fails on the
 * pre-settings version of the file it inspects.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const src = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8")

describe("Prompt settings RPC contract", () => {
  test("rpc.ts declares getSettings, setSetting, the five-key enum, and a topic and created flag on changed", () => {
    const rpc = src("rpc.ts")
    expect(rpc).toMatch(/\bgetSettings\s*:\s*\{/)
    expect(rpc).toMatch(/\bsetSetting\s*:\s*\{/)
    expect(rpc, "key enum must be exactly the five real settings").toMatch(
      /\bkey\s*:\s*\{[\s\S]*?enum\s*:\s*\[\s*"autoDismissDays"\s*,\s*"hideOldHours"\s*,\s*"openOnNewPrompt"\s*,\s*"narrowNoAutoOpen"\s*,\s*"discordWebhookEnabled"\s*\]/,
    )
    expect(rpc, "removed dead settings must not stay in the contract").not.toMatch(/["'](sidebar|showPrompts)["']/)
    expect(rpc, "changed event must carry a topic so settings emit is distinguishable").toMatch(
      /required:\s*\[\s*"topic"\s*\]/,
    )
    expect(rpc, "getSettings must expose the masked webhook state").toMatch(/discordWebhookConfigured/)
    expect(rpc, "getSettings must expose the masked webhook hint").toMatch(/discordWebhookHint/)
    expect(rpc, "getSettings must expose the notification toggle").toMatch(/discordWebhookEnabled/)
    expect(rpc, "getSettings must expose the retention numbers").toMatch(/autoDismissDays:\s*\{\s*type:\s*"number"/)
    expect(rpc, "getSettings must expose the hide-old number").toMatch(/hideOldHours:\s*\{\s*type:\s*"number"/)
    expect(rpc, "setSetting must accept boolean or numeric values").toMatch(
      /value:\s*\{\s*type:\s*\[\s*"boolean"\s*,\s*"number"\s*\]/,
    )
    expect(rpc, "the webhook write must be a dedicated RPC").toMatch(/\bsetDiscordWebhook\s*:\s*\{/)
    expect(rpc, "the webhook test must be a dedicated RPC").toMatch(/\btestDiscordWebhook\s*:\s*\{/)
  })
})

describe("Prompt settings server handlers", () => {
  test("index.ts registers both handlers, backs them with the settings store, and emits changed(settings)", () => {
    const index = src("index.ts")
    expect(index).toMatch(/\bgetSettings\s*:\s*async/)
    expect(index).toMatch(/\bsetSetting\s*:\s*async/)
    expect(index, "server must use a persisted settings store").toMatch(/\breadSettings\b/)
    expect(index, "server must use a persisted settings store").toMatch(/\bwriteSetting\b/)
    expect(index, "server must default openOnNewPrompt off unless stored true").toMatch(/openOnNewPrompt:\s*row\?\.openOnNewPrompt === true/)
    expect(index, "creation must emit changed with the created flag").toMatch(/emitChanged\(prompt,\s*true\)/)
    expect(index, "server must default narrowNoAutoOpen on unless stored false").toMatch(/narrowNoAutoOpen:\s*row\?\.narrowNoAutoOpen !== false/)
    expect(index, "server must default discordWebhookEnabled on unless stored false").toMatch(/discordWebhookEnabled:\s*row\?\.discordWebhookEnabled !== false/)
    expect(index, "server must default autoDismissDays from the shipped default").toMatch(
      /autoDismissDays:\s*nonNegativeNumber\(row\?\.autoDismissDays,\s*DEFAULT_SETTINGS\.autoDismissDays\)/,
    )
    expect(index, "server must default hideOldHours from the shipped default").toMatch(
      /hideOldHours:\s*nonNegativeNumber\(row\?\.hideOldHours,\s*DEFAULT_SETTINGS\.hideOldHours\)/,
    )
    expect(index, "removed dead settings must not stay in the server").not.toMatch(/["'](sidebar|showPrompts)["']/)
    expect(index, "retention sweeps on startup and settings changes").toMatch(/sweepOldDecisions/)
    expect(index, "the periodic sweep timer must be unref'd").toMatch(/unref\(\).*|unrefSweep/)
    expect(index, "mutation must emit the changed event with topic settings").toMatch(
      /emit\(\s*["']changed["']\s*,\s*\{\s*topic\s*:\s*["']settings["']/,
    )
    expect(index, "the server must register the webhook write").toMatch(/\bsetDiscordWebhook\s*:\s*async/)
    expect(index, "the server must register the webhook test").toMatch(/\btestDiscordWebhook\s*:\s*async/)
    expect(index, "new prompts must notify fire-and-forget after the changed emit").toMatch(
      /emitChanged\(prompt, true\)\s*\n\s*void notifyNewPrompt\(prompt\)/,
    )
    expect(index, "the boolean writer must spread the raw stored settings so a toggle flip keeps the URL").toMatch(
      /writeStoredSettings\(\{ \.\.\.readStoredSettings\(\), \[key as SettingKey\]: value \}\)/,
    )
  })

  test("discord.ts stays server-only: shared.ts never imports it", () => {
    expect(src("shared.ts"), "shared.ts must not import the server-only discord module").not.toContain(
      '"./discord.ts"',
    )
    expect(src("index.ts"), "only the server entry imports the discord module").toContain('"./discord.ts"')
  })
})

describe("Prompt open-on-new-prompt wiring", () => {
  test("rpc.ts changed schema declares the created flag", () => {
    const rpc = src("rpc.ts")
    expect(rpc, "changed event must carry created").toMatch(/created:\s*\{\s*type:\s*"boolean"\s*\}/)
  })
})
