import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";
import { type WebSocket, WebSocketServer } from "ws";
import { createChat } from "../src/chat.ts";
import { startDiscord } from "../src/discord.ts";
import { FatalError } from "../src/network.ts";
import { config, type Json, json, listen, memoryStore, mockLlm, until } from "./helpers.ts";

const llm = await mockLlm();
const { db, store } = await memoryStore();
const chat = createChat(config(llm.url), store);

/** Enough of Discord's REST API and gateway to log in, get messages and answer. */
const calls: { method: string; path: string; body: Json }[] = [];
const bot = { id: "900", username: "TestBot", discriminator: "0", global_name: null, avatar: null, bot: true };
const ann = { id: "7", username: "ann", discriminator: "0", global_name: "Ann", avatar: null };
let socket: WebSocket | undefined;
let sequence = 0;
let identify: Json | undefined;
const dispatch = (t: string, d: Json) => socket!.send(JSON.stringify({ op: 0, t, s: ++sequence, d }));

const server = createServer(async (req, res) => {
	const path = req.url!.replace(/^\/v10/, "").replace(/\?.*/, "");
	const answer = (status: number, out: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(out));
	if (req.headers.authorization === "Bot bad") return answer(401, { message: "401: Unauthorized", code: 0 });
	const body = await json(req);
	calls.push({ method: req.method!, path, body });
	if (path === "/gateway/bot") {
		return answer(200, { url: base.replace("http", "ws"), shards: 1, session_start_limit: { total: 1000, remaining: 1000, reset_after: 0, max_concurrency: 1 } });
	}
	if (path.endsWith("/messages")) return answer(200, { id: String(5000 + calls.length), channel_id: path.split("/")[2], author: bot, content: body.content, timestamp: new Date().toISOString(), mentions: [], attachments: [], embeds: [], type: 0 });
	if (path.endsWith("/commands")) return answer(200, []);
	if (path.endsWith("/callback") || path.endsWith("/typing")) return res.writeHead(204).end();
	answer(200, {});
});
const base = await listen(server);
const gateway = new WebSocketServer({ server });
gateway.on("connection", (ws) => {
	socket = ws;
	ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30_000 } }));
	ws.on("message", (raw) => {
		const { op, d } = JSON.parse(raw.toString());
		if (op === 1) ws.send(JSON.stringify({ op: 11 }));
		if (op === 6) dispatch("RESUMED", {});
		if (op !== 2) return;
		identify = d;
		dispatch("READY", { v: 10, user: bot, guilds: [{ id: "1", unavailable: true }], session_id: "s", resume_gateway_url: base.replace("http", "ws"), application: { id: "900", flags: 0 } });
		dispatch("GUILD_CREATE", {
			id: "1", name: "Server", owner_id: "7", roles: [{ id: "1", name: "@everyone", permissions: "0", position: 0, color: 0 }], emojis: [], stickers: [], features: [],
			channels: [{ id: "10", type: 0, name: "general", position: 0, permission_overwrites: [] }], members: [], threads: [], presences: [], voice_states: [], stage_instances: [], guild_scheduled_events: [],
		});
	});
});
after(async () => {
	gateway.close();
	server.closeAllConnections();
	server.close();
	llm.close();
	await db.close();
});

let id = 100;
const say = (content: string, more: Json = {}) =>
	dispatch("MESSAGE_CREATE", {
		id: String(id++), channel_id: "10", guild_id: "1", author: ann, member: { nick: "Annie", roles: [], joined_at: null }, content, timestamp: new Date().toISOString(),
		edited_timestamp: null, tts: false, mention_everyone: false, mentions: [], mention_roles: [], attachments: [], embeds: [], pinned: false, type: 0, ...more,
	});
const sent = () => calls.filter((c) => c.method === "POST" && c.path.endsWith("/messages"));
const reply = async (count = 1) => {
	const n = sent().length;
	await until(() => sent().length >= n + count);
	return sent().at(-1)!;
};

test("a refused token is a clear error", async () => {
	await assert.rejects(startDiscord("bad", chat, () => {}, base), (e: Error) => e instanceof FatalError && /refused DISCORD_TOKEN/.test(e.message));
});

test("answers mentions, DMs and /reset", async () => {
	const fatal: Error[] = [];
	const network = await startDiscord("good", chat, (e) => fatal.push(e), base);
	assert.ok(network.connected());
	assert.equal(identify!.intents & (1 << 15), 0, "doesn't ask for the Message Content intent");
	const registered = calls.find((c) => c.method === "PUT" && c.path === "/applications/900/commands")!.body as unknown as Json[];
	assert.deepEqual(registered.map((c) => c.name), ["reset", "id"]);

	say("nobody asked the bot");
	say("<@900> hello @everyone", { mentions: [bot] });
	const first = await reply();
	assert.equal(first.path, "/channels/10/messages");
	assert.equal(first.body.content, "echo Annie: hello @everyone");
	assert.deepEqual(first.body.allowed_mentions.parse, [], "can't ping anyone");
	assert.equal(first.body.message_reference.message_id, "101");
	assert.equal(llm.requests.length, 1);

	say("just us", { channel_id: "20", channel_type: 1, guild_id: undefined, member: undefined });
	const dm = await reply();
	assert.equal(dm.path, "/channels/20/messages");
	assert.equal(dm.body.content, "echo just us");

	llm.respond = () => ({ status: 200, body: { choices: [{ message: { content: "long ".repeat(700) } }] } });
	say("<@900> write a lot", { mentions: [bot] });
	await reply(2);
	assert.ok(sent().every((c) => c.body.content.length <= 2000));

	assert.ok((await store.history("discord:10", 10)).length > 0);
	dispatch("INTERACTION_CREATE", {
		id: "300", application_id: "900", type: 2, token: "it", version: 1, channel_id: "10", channel: { id: "10", type: 0 }, guild_id: "1", locale: "en-US", entitlements: [],
		member: { user: ann, roles: [], permissions: "0", joined_at: null }, app_permissions: "0", attachment_size_limit: 0, authorizing_integration_owners: {}, data: { id: "1", name: "reset", type: 1 },
	});
	await until(() => calls.some((c) => c.method === "PATCH" && /forgotten/.test(c.body.content)));
	assert.equal((await store.history("discord:10", 10)).length, 0);

	// Discord drops connections now and then; the bot comes back by itself.
	const dropped = socket;
	dropped!.close(4000);
	await until(() => !network.connected());
	await until(() => network.connected());
	assert.notEqual(socket, dropped);
	assert.equal(fatal.length, 0);

	// 4004: the token was reset while the bot was running.
	socket!.close(4004);
	await until(() => fatal.length > 0);
	assert.match(fatal[0]!.message, /DISCORD_TOKEN/);
	assert.ok(!network.connected());
	await network.close();
});
