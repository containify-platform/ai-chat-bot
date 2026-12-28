import net from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { createChat } from "./chat.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { startDiscord } from "./discord.ts";
import { startHealth } from "./health.ts";
import { FatalError, type Network } from "./network.ts";
import { Store } from "./store.ts";
import { startTelegram } from "./telegram.ts";

function fail(e: unknown): never {
	// Messages meant for the owner stand alone; anything else is a bug worth a stack.
	console.error(e instanceof ConfigError || e instanceof FatalError ? `Error: ${e.message}` : e);
	process.exit(1);
}

/** Creates the tables. Postgres may still be starting when the bot does, so it gets a minute. */
async function migrate(store: Store) {
	const deadline = Date.now() + 60_000;
	for (;;) {
		try {
			return await store.migrate();
		} catch (e) {
			const err = e as Error & { code?: string };
			if (Date.now() > deadline) throw new FatalError(`Can't use the database in DATABASE_URL: ${err.message || err.code}`);
			console.log(`postgres: not ready (${err.code ?? err.message}), trying again`);
			await sleep(2000);
		}
	}
}

// Node.js gives each address of a host half a second to connect before trying
// the next. Telegram can take over a second, and its next address is IPv6,
// which fails where there's no IPv6 route to the internet.
net.setDefaultAutoSelectFamilyAttemptTimeout(5000);

async function main() {
	const config = loadConfig(process.env);
	const networks: Network[] = [];

	let stopping = false;
	const stop = async () => {
		if (stopping) return;
		stopping = true;
		console.log("stopping: finishing the answers being written");
		// Exit within 20 seconds whatever happens.
		setTimeout(() => process.exit(0), 20_000).unref();
		await Promise.allSettled(networks.map((n) => n.stop()));
		await Promise.allSettled(networks.map((n) => n.idle()));
		await Promise.allSettled(networks.map((n) => n.close()));
		process.exit(0);
	};
	process.on("SIGTERM", stop);
	process.on("SIGINT", stop);

	const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 5, connectionTimeoutMillis: 10_000 });
	pool.on("error", (e) => console.error(`postgres: ${e.message}`));
	const store = new Store(pool);
	await migrate(store);
	const chat = createChat(config, store);

	const starts: Promise<Network>[] = [];
	if (config.discordToken) starts.push(startDiscord(config.discordToken, chat, fail));
	if (config.telegramToken) starts.push(startTelegram(config.telegramToken, chat, fail, config.telegramApiRoot));
	startHealth(networks, starts.length, config.healthPort);
	await Promise.all(starts.map(async (start) => networks.push(await start)));

	console.log(`ready: ${config.llm.model} at ${config.llm.baseUrl}, ${config.allowedIds.size ? `${config.allowedIds.size} allowed IDs` : "open to everyone"}`);
}

main().catch(fail);
