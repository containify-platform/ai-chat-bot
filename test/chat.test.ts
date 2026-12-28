import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createChat, type Incoming } from "../src/chat.ts";
import { config, memoryStore, mockLlm } from "./helpers.ts";

const llm = await mockLlm();
const { db, store } = await memoryStore();
after(async () => {
	llm.close();
	await db.close();
});

const echo = llm.respond;
const from = (chatId: string, text: string, more: Partial<Incoming> = {}): Incoming => ({
	network: "telegram", userId: `user-${chatId}`, userName: "Ann", chatId, shared: false, text, ...more,
});

test("sends the model, key, system prompt and history", async () => {
	const chat = createChat(config(llm.url, { SYSTEM_PROMPT: "Be brief." }), store);
	assert.equal(await chat.reply(from("a", "one")), "echo one");
	assert.equal(await chat.reply(from("a", "two")), "echo two");
	const { headers, body } = llm.requests.at(-1)!;
	assert.equal(headers.authorization, "Bearer sk-secret");
	assert.equal(body.model, "test-model");
	assert.deepEqual(body.messages, [
		{ role: "system", content: "Be brief." },
		{ role: "user", content: "one" },
		{ role: "assistant", content: "echo one" },
		{ role: "user", content: "two" },
	]);
});

test("chats don't see each other, and shared ones name the sender", async () => {
	const chat = createChat(config(llm.url), store);
	await chat.reply(from("b", "hello", { shared: true }));
	assert.deepEqual(llm.requests.at(-1)!.body.messages.slice(1), [{ role: "user", content: "Ann: hello" }]);
});

test("caps the history, in the request and in the database", async () => {
	const chat = createChat(config(llm.url, { HISTORY_MESSAGES: "4" }), store);
	for (const n of [1, 2, 3, 4]) await chat.reply(from("c", `q${n}`));
	assert.deepEqual(llm.requests.at(-1)!.body.messages.slice(1).map((m: any) => m.content), ["q2", "echo q2", "q3", "echo q3", "q4"]);
	const { rows } = await db.query("select count(*)::int as n from messages where chat = 'telegram:c'");
	assert.equal(rows[0].n, 4);
});

test("reset forgets one chat only", async () => {
	const chat = createChat(config(llm.url), store);
	await chat.reply(from("d", "x"));
	await chat.reply(from("e", "y"));
	await chat.reset(from("d", ""));
	assert.equal((await store.history("telegram:d", 10)).length, 0);
	assert.equal((await store.history("telegram:e", 10)).length, 2);
});

test("answers a chat's messages in order", async () => {
	const chat = createChat(config(llm.url), store);
	const start = llm.requests.length;
	await Promise.all(["1", "2", "3"].map((t) => chat.reply(from("f", t))));
	assert.deepEqual(llm.requests.slice(start).map((r) => r.body.messages.at(-1).content), ["1", "2", "3"]);
	assert.equal(llm.requests.at(-1)!.body.messages.length, 6);
});

test("limits each person per hour", async () => {
	const chat = createChat(config(llm.url, { USER_HOURLY_LIMIT: "2" }), store);
	const asked = llm.requests.length;
	const answers = [];
	for (const chatId of ["g1", "g2", "g3"]) answers.push(await chat.reply(from(chatId, "hi", { userId: "greedy" })));
	assert.match(answers[2]!, /2 questions in the last hour/);
	assert.equal(await chat.reply(from("g3", "hi", { userId: "other" })), "echo hi");
	assert.equal(llm.requests.length - asked, 3);

	await db.query("update questions set asked_at = now() - interval '61 minutes' where user_id = 'telegram:greedy'");
	assert.equal(await chat.reply(from("g1", "again", { userId: "greedy" })), "echo again");
});

test("limits everyone together per day, and forgets older questions", async () => {
	await db.query("delete from questions");
	const chat = createChat(config(llm.url, { DAILY_LIMIT: "3" }), store);
	const answers = await Promise.all([1, 2, 3, 4, 5].map((n) => chat.reply(from(`h${n}`, "hi"))));
	assert.ok(answers.filter((a) => a === "echo hi").length <= 3);
	assert.match(await chat.reply(from("h9", "hi")) + answers.join(), /limit of questions for today/);
	await db.query("update questions set asked_at = now() - interval '25 hours'");
	assert.equal(await chat.reply(from("h9", "hi")), "echo hi");
	const { rows } = await db.query("select count(*)::int as n from questions");
	assert.equal(rows[0].n, 1);
});

test("the allowlist takes people, chats and servers, and tells others their ID", async () => {
	const chat = createChat(config(llm.url, { ALLOWED_IDS: "boss, room server" }), store);
	const asked = llm.requests.length;
	assert.match(await chat.reply(from("i", "hi", { userId: "stranger" })), /private.*stranger/);
	assert.match(await chat.reset(from("i", "", { userId: "stranger" })), /private/);
	assert.equal(llm.requests.length, asked);
	assert.equal(await chat.reply(from("i", "hi", { userId: "boss" })), "echo hi");
	assert.equal(await chat.reply(from("room", "hi")), "echo hi");
	assert.equal(await chat.reply(from("j", "hi", { groupIds: ["server"] })), "echo hi");
});

test("API errors are logged without the key, and not remembered", async (t) => {
	const log = t.mock.method(console, "error", () => {});
	const chat = createChat(config(llm.url), store);
	const cases: [ReturnType<typeof echo>, RegExp][] = [
		[{ status: 401, body: "bad key sk-secret" }, /401 \(check LLM_API_KEY\): bad key \*\*\*/],
		[{ status: 500, body: "boom" }, /answered 500: boom/],
		[{ status: 200, body: "<html>" }, /didn't answer with JSON/],
		[{ status: 200, body: { choices: [] } }, /empty message/],
	];
	for (const [answer, expected] of cases) {
		llm.respond = () => answer;
		assert.match(await chat.reply(from("k", "hi")), /couldn't get an answer/);
		assert.match(log.mock.calls.at(-1)!.arguments[0], expected);
	}
	llm.respond = echo;
	assert.equal((await store.history("telegram:k", 10)).length, 0);
	assert.equal(await chat.reply(from("k", "still works")), "echo still works");

	const down = createChat(config("http://127.0.0.1:59999/v1"), store);
	await down.reply(from("k", "hi"));
	assert.match(log.mock.calls.at(-1)!.arguments[0], /can't reach the LLM API.*ECONNREFUSED/);
});
