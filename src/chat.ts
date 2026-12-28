import type { Config } from "./config.ts";
import { complete } from "./llm.ts";
import type { Store } from "./store.ts";

/** A message to the bot, whichever network it came from. */
export type Incoming = {
	network: "discord" | "telegram";
	userId: string;
	userName: string;
	chatId: string;
	/** More IDs the allowlist may name, such as the Discord server's. */
	groupIds?: string[];
	/** More than one person talks in this chat, so each message says who wrote it. */
	shared: boolean;
	text: string;
};

export type Chat = ReturnType<typeof createChat>;

/** What the bot does with a message. The network files only receive and send. */
export function createChat(config: Config, store: Store) {
	const queues = new Map<string, Promise<unknown>>();

	/** One at a time per chat, so each answer sees the one before it. Other chats don't wait. */
	function inTurn<T>(chat: string, work: () => Promise<T>): Promise<T> {
		const turn = (queues.get(chat) ?? Promise.resolve()).then(work);
		const settled = turn.catch(() => {}).then(() => {
			if (queues.get(chat) === settled) queues.delete(chat);
		});
		queues.set(chat, settled);
		return turn;
	}

	/** The reason this person can't use the bot here, or undefined if they can. */
	function refusal(m: Omit<Incoming, "text">): string | undefined {
		const { allowedIds } = config;
		if (!allowedIds.size || [m.userId, m.chatId, ...(m.groupIds ?? [])].some((id) => allowedIds.has(id))) return;
		return `This bot is private. To use it, ask its owner to allow your ID: ${m.userId}`;
	}

	async function answer(m: Incoming): Promise<string> {
		const no = refusal(m);
		if (no) return no;
		if (!m.text) return "Send me some text. I can't read pictures or files.";

		const chat = `${m.network}:${m.chatId}`;
		return inTurn(chat, async () => {
			const over = await store.admit(`${m.network}:${m.userId}`, { userHourly: config.userHourlyLimit, daily: config.dailyLimit });
			if (over === "user") return `You've asked ${config.userHourlyLimit} questions in the last hour, which is the limit. Try again later.`;
			if (over === "daily") return "I've reached my limit of questions for today. Try again later.";

			const question = m.shared ? `${m.userName}: ${m.text}` : m.text;
			const reply = await complete(config.llm, [
				{ role: "system", content: config.systemPrompt },
				...(await store.history(chat, config.historyMessages)),
				{ role: "user", content: question },
			]);
			await store.remember(chat, question, reply, config.historyMessages);
			return reply;
		});
	}

	return {
		/** The reply to a message. Never throws: what went wrong goes to the log. */
		async reply(m: Incoming): Promise<string> {
			try {
				return await answer(m);
			} catch (e) {
				console.error(`${m.network}: no answer: ${(e as Error).message}`);
				return "Sorry, I couldn't get an answer. The bot's logs say why.";
			}
		},

		async reset(m: Omit<Incoming, "text">): Promise<string> {
			const no = refusal(m);
			if (no) return no;
			const chat = `${m.network}:${m.chatId}`;
			try {
				await inTurn(chat, () => store.forget(chat));
				return "Done. I've forgotten this conversation.";
			} catch (e) {
				console.error(`${m.network}: reset failed: ${(e as Error).message}`);
				return "Sorry, that didn't work. The bot's logs say why.";
			}
		},
	};
}
