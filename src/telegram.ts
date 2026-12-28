import { setTimeout as sleep } from "node:timers/promises";
import { Bot, type Context, GrammyError, HttpError } from "grammy";
import type { Chat, Incoming } from "./chat.ts";
import { FatalError, keepTyping, type Network, tracker } from "./network.ts";
import { splitMessage } from "./split.ts";

const MAX_LENGTH = 4096;
const RETRY_MS = 3000;
const HELP = "Send me a message and I'll answer. In a group, reply to one of my messages or use /ask.\n\n/ask <question>: ask something\n/reset: forget this conversation\n/id: show your ID and this chat's";

export async function startTelegram(token: string, chat: Chat, onFatal: (e: Error) => void, apiRoot?: string): Promise<Network> {
	const bot = new Bot(token, { client: { apiRoot } });
	const replies = tracker();

	// getUpdates answers at least every 30 seconds while Telegram can be reached.
	// grammY retries by itself when it can't, without saying so.
	let lastAnswer = 0;
	let unreachable = false;
	bot.api.config.use(async (prev, method, payload, signal) => {
		try {
			const res = await prev(method, payload, signal);
			if (unreachable) console.log("telegram: reconnected");
			unreachable = false;
			if (res.ok && (method === "getUpdates" || method === "getMe")) lastAnswer = Date.now();
			return res;
		} catch (e) {
			if (!unreachable && !signal?.aborted) {
				unreachable = true;
				const cause = e instanceof HttpError ? (e.error as Error & { code?: string }) : undefined;
				console.error(`telegram: can't reach Telegram (${cause?.code ?? cause?.name ?? "network error"}), trying again`);
			}
			throw e;
		}
	});

	const who = (ctx: Context): Omit<Incoming, "text"> => ({
		network: "telegram",
		userId: String(ctx.from!.id),
		userName: ctx.from!.first_name,
		chatId: String(ctx.chat!.id),
		shared: ctx.chat!.type !== "private",
	});

	async function send(ctx: Context, text: string) {
		for (const [i, part] of splitMessage(text, MAX_LENGTH).entries()) {
			await ctx.reply(part, i === 0 ? { reply_parameters: { message_id: ctx.msg!.message_id, allow_sending_without_reply: true } } : {});
		}
	}

	// Handlers don't wait for the answer: grammY hands out updates one by one,
	// so one slow answer would hold up every other chat.
	const ask = (ctx: Context, text: string) =>
		replies.run("telegram", async () => {
			const stopTyping = keepTyping(() => ctx.replyWithChatAction("typing"), 5000);
			try {
				await send(ctx, await chat.reply({ ...who(ctx), text: text.trim() }));
			} finally {
				stopTyping();
			}
		});

	const messages = bot.on("message").filter((ctx) => !ctx.from.is_bot);
	messages.command(["start", "help"], (ctx) => replies.run("telegram", () => send(ctx, HELP)));
	messages.command("id", (ctx) => replies.run("telegram", () => send(ctx, `Your ID: ${ctx.from.id}\nThis chat's ID: ${ctx.chat.id}`)));
	messages.command("reset", (ctx) => replies.run("telegram", async () => send(ctx, await chat.reset(who(ctx)))));
	messages.command("ask", (ctx) => {
		if (ctx.match.trim()) ask(ctx, ctx.match);
		else replies.run("telegram", () => send(ctx, "Write your question after the command: /ask why is the sky blue?"));
	});
	messages.use((ctx) => {
		const text = ctx.msg.text ?? ctx.msg.caption ?? "";
		const mention = `@${ctx.me.username}`;
		const mentioned = text.toLowerCase().includes(mention.toLowerCase());
		const isReply = ctx.msg.reply_to_message?.from?.id === ctx.me.id;
		// Members joining, pinned messages and the like have no text.
		const isContent = !!text || !!ctx.msg.photo || !!ctx.msg.document || !!ctx.msg.voice || !!ctx.msg.sticker;
		if (isContent && (ctx.chat.type === "private" || mentioned || isReply)) ask(ctx, text.replace(new RegExp(mention, "ig"), ""));
	});
	bot.catch((e) => console.error(`telegram: ${e.message}`));

	try {
		await bot.init(); // Retries by itself while Telegram can't be reached.
	} catch (e) {
		// 401: a token it doesn't know. 404: not the shape of a token at all.
		if (e instanceof GrammyError && (e.error_code === 401 || e.error_code === 404)) {
			throw new FatalError("Telegram refused TELEGRAM_TOKEN. Copy the token again from @BotFather (/mybots, API Token).");
		}
		throw e;
	}
	await bot.api.setMyCommands([
		{ command: "ask", description: "Ask something" },
		{ command: "reset", description: "Forget this conversation" },
		{ command: "id", description: "Show your ID and this chat's" },
	]).catch((e: Error) => console.error(`telegram: couldn't set the command menu: ${e.message}`));

	// Telegram gives a bot's messages to one program at a time, and cuts off the
	// one that asked first (409). A deploy runs the old and the new replica side
	// by side for a moment, so wait for the other one to go instead of exiting.
	let stopping = false;
	let conflicts = 0;
	async function poll() {
		while (!stopping) {
			try {
				return await bot.start({ allowed_updates: ["message"] });
			} catch (e) {
				if (!(e instanceof GrammyError && e.error_code === 409)) throw e;
				if (++conflicts === 1) console.log("telegram: another copy of this bot is running, as during a deploy. Waiting for it to stop.");
				if (conflicts === 20) console.error("telegram: another program is still running this bot. Stop it, or make a second bot in @BotFather.");
				await sleep(RETRY_MS);
			}
		}
	}
	poll().catch((e) => {
		if (e instanceof GrammyError && e.error_code === 401) {
			onFatal(new FatalError("Telegram no longer accepts TELEGRAM_TOKEN. Copy the new one from @BotFather."));
		} else onFatal(e);
	});
	console.log(`telegram: connected as @${bot.botInfo.username}`);

	return {
		name: "telegram",
		connected: () => Date.now() - lastAnswer < 90_000,
		stop: () => {
			stopping = true;
			return bot.stop();
		},
		idle: replies.idle,
		close: async () => {},
	};
}
