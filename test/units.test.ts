import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { splitMessage } from "../src/split.ts";

const env = { DISCORD_TOKEN: "x", DATABASE_URL: "postgres://x", LLM_BASE_URL: "http://llm:4000/v1/", LLM_MODEL: "m" };

test("config: says what's missing", () => {
	assert.throws(() => loadConfig({ ...env, DISCORD_TOKEN: " " }), /No bot token/);
	assert.throws(() => loadConfig({ ...env, LLM_MODEL: "" }), /LLM_MODEL is not set/);
	assert.throws(() => loadConfig({ ...env, LLM_BASE_URL: "api.openai.com" }), /must be an http/);
	assert.throws(() => loadConfig({ ...env, DAILY_LIMIT: "many" }), /DAILY_LIMIT must be a whole number/);
});

test("config: one token is enough, and the URL's last slash goes", () => {
	assert.equal(loadConfig(env).telegramToken, undefined);
	assert.equal(loadConfig({ ...env, DISCORD_TOKEN: undefined, TELEGRAM_TOKEN: "y" }).discordToken, undefined);
	assert.equal(loadConfig(env).llm.baseUrl, "http://llm:4000/v1");
});

test("split: short messages stay whole", () => {
	assert.deepEqual(splitMessage(" hi ", 2000), ["hi"]);
});

test("split: at line breaks and spaces, losing no words", () => {
	const text = Array.from({ length: 900 }, (_, i) => `word${i}${i % 40 === 39 ? "\n\n" : ""}`).join(" ");
	const parts = splitMessage(text, 2000);
	assert.ok(parts.length > 2 && parts.every((p) => p.length <= 2000));
	assert.deepEqual(parts.join(" ").split(/\s+/), text.split(/\s+/));
});

test("split: a text with no breaks, and emoji", () => {
	const parts = splitMessage("😀".repeat(3000), 1999);
	assert.ok(parts.every((p) => p.length <= 1999));
	assert.equal(parts.join(""), "😀".repeat(3000));
});

test("split: closes a code block and opens it again", () => {
	const code = Array.from({ length: 200 }, (_, i) => `const n${i} = ${i};`).join("\n");
	const parts = splitMessage(`Here:\n\`\`\`ts\n${code}\n\`\`\`\nDone.`, 2000);
	assert.ok(parts.length > 1);
	for (const p of parts) {
		assert.ok(p.length <= 2000);
		assert.equal((p.match(/^```/gm) ?? []).length % 2, 0);
	}
	assert.ok(parts[1]!.startsWith("```ts\n"));
	assert.equal(parts.join("\n").match(/const n\d+/g)!.length, 200);
});
