import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";
import { createChat } from "../src/chat.ts";
import { FatalError } from "../src/network.ts";
import { startTelegram } from "../src/telegram.ts";
import { config, type Json, json, listen, memoryStore, mockLlm, until } from "./helpers.ts";

const llm = await mockLlm();
const { db, store } = await memoryStore();
const chat = createChat(config(llm.url), store);

/** Enough of the Bot API for polling and sending. */
const updates: Json[] = [];
const sent: Json[] = [];
let conflict = false;
let down = false;
let nextId = 1;
const me = { id: 99, is_bot: true, first_name: "Bot", username: "TestBot" };
const server = createServer(async (req, res) => {
	if (down) return void req.socket.destroy();
	const [, token, method] = req.url!.match(/^\/bot([^/]+)\/(\w+)/)!;
	const body = await json(req);
	const answer = (status: number, out: Json) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(out));
	if (token !== "1:good") return answer(401, { ok: false, error_code: 401, description: "Unauthorized" });
	if (method === "getUpdates") {
		if (conflict) return answer(409, { ok: false, error_code: 409, description: "Conflict" });
		await new Promise((r) => setTimeout(r, 20));
		return answer(200, { ok: true, result: updates.splice(0) });
	}
	if (method === "sendMessage") sent.push(body);
	answer(200, { ok: true, result: method === "getMe" ? me : method === "sendMessage" ? { message_id: 1, date: 0, chat: { id: 1 } } : true });
});
const api = await listen(server);
after(async () => {
	server.closeAllConnections();
	server.close();
	llm.close();
	await db.close();
});

const say = (text: string, more: Json = {}) =>
	updates.push({
		update_id: nextId++,
		message: {
			message_id: nextId, date: 0, text, from: { id: 7, is_bot: false, first_name: "Ann" }, chat: { id: 7, type: "private" },
			...(text.startsWith("/") && { entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0]!.length }] }),
			...more,
		},
	});

test("a refused token is a clear error", async () => {
	await assert.rejects(startTelegram("1:bad", chat, () => {}, api), (e: Error) => e instanceof FatalError && /refused TELEGRAM_TOKEN/.test(e.message));
});

test("answers messages and commands, and survives a lost connection", async (t) => {
	const fatal: Error[] = [];
	const network = await startTelegram("1:good", chat, (e) => fatal.push(e), api);
	const reply = async () => {
		const n = sent.length;
		await until(() => sent.length > n);
		return sent.at(-1)!;
	};
	const group = { chat: { id: -100, type: "supergroup", title: "G" } };

	say("hello");
	assert.equal((await reply()).text, "echo hello");
	assert.ok(network.connected());
	say("/start");
	assert.match((await reply()).text, /I'll answer/);
	say("/id", group);
	assert.match((await reply()).text, /Your ID: 7\nThis chat's ID: -100/);

	say("nobody asked the bot", group);
	say("hey @testbot what's up", group);
	assert.equal((await reply()).text, "echo Ann: hey  what's up");
	say("and you?", { ...group, reply_to_message: { message_id: 1, date: 0, chat: group.chat, from: me } });
	assert.equal((await reply()).text, "echo Ann: and you?");
	say("/ask@TestBot why", group);
	assert.equal((await reply()).text, "echo Ann: why");
	assert.ok(!llm.requests.some((r) => JSON.stringify(r.body).includes("nobody asked")));

	say("/reset");
	assert.match((await reply()).text, /forgotten/);
	assert.equal((await store.history("telegram:7", 10)).length, 0);

	llm.respond = () => ({ status: 200, body: { choices: [{ message: { content: "long ".repeat(1500) } }] } });
	const n = sent.length;
	say("write a lot");
	await until(() => sent.length === n + 2);
	assert.ok(sent.slice(n).every((m) => m.text.length <= 4096));

	const log = t.mock.method(console, "error", () => {});
	down = true;
	await until(() => log.mock.calls.length > 0);
	assert.match(log.mock.calls[0]!.arguments[0], /can't reach Telegram/);
	assert.ok(!JSON.stringify(log.mock.calls[0]!.arguments).includes("good"), "the token isn't logged");
	down = false;
	say("back?");
	await until(() => sent.at(-1)!.text !== "" && llm.requests.at(-1)!.body.messages.at(-1).content === "back?");

	// A deploy: the other replica takes over the polling, then goes away.
	const info = t.mock.method(console, "log", () => {});
	conflict = true;
	await until(() => info.mock.callCount() > 0);
	assert.match(info.mock.calls[0]!.arguments[0], /another copy of this bot is running/);
	conflict = false;
	say("still there?");
	await until(() => llm.requests.at(-1)!.body.messages.at(-1).content === "still there?");
	assert.deepEqual(fatal, []);
	await network.stop();
	await network.idle();
});
