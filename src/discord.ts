import { setTimeout as sleep } from "node:timers/promises";
import {
	ApplicationIntegrationType,
	type ChatInputCommandInteraction,
	Client,
	DiscordjsErrorCodes,
	Events,
	GatewayIntentBits,
	InteractionContextType,
	type Message,
	MessageFlags,
	Partials,
	SlashCommandBuilder,
	Status,
} from "discord.js";
import type { Chat, Incoming } from "./chat.ts";
import { FatalError, keepTyping, type Network, tracker } from "./network.ts";
import { splitMessage } from "./split.ts";

const MAX_LENGTH = 2000;

const COMMANDS = [
	new SlashCommandBuilder().setName("reset").setDescription("Forget the conversation in this channel"),
	new SlashCommandBuilder().setName("id").setDescription("Show your ID, this channel's and this server's"),
].map((c) => c.setIntegrationTypes(ApplicationIntegrationType.GuildInstall).setContexts(InteractionContextType.Guild, InteractionContextType.BotDM).toJSON());

/** What the allowlist may name besides the person and the channel: the server, and a thread's channel. */
const groupIds = (m: Message | ChatInputCommandInteraction) => [m.guildId, m.channel?.isThread() ? m.channel.parentId : null].filter((id) => id !== null);

export async function startDiscord(token: string, chat: Chat, onFatal: (e: Error) => void, api?: string): Promise<Network> {
	const client = new Client({
		// No privileged intents: Discord sends the text of messages that mention
		// the bot, and of DMs, without the Message Content intent.
		intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages],
		partials: [Partials.Channel], // DMs
		// Whatever the model writes, it can't ping @everyone, roles or people.
		allowedMentions: { parse: [], repliedUser: true },
		...(api && { rest: { api } }),
	});
	const replies = tracker();
	let stopping = false;

	async function onMessage(message: Message) {
		const me = client.user!.id;
		// A reply to one of the bot's messages mentions it too, unless the ping is turned off.
		if (message.author.bot || (message.guildId && !message.mentions.users.has(me))) return;
		if (!message.channel.isSendable()) return;
		const channel = message.channel;

		const incoming: Incoming = {
			network: "discord",
			userId: message.author.id,
			userName: message.member?.displayName ?? message.author.displayName,
			chatId: message.channelId,
			groupIds: groupIds(message),
			shared: !!message.guildId,
			text: message.content.replaceAll(new RegExp(`<@!?${me}>`, "g"), "").trim(),
		};
		const stopTyping = keepTyping(() => channel.sendTyping(), 8000);
		try {
			const [first, ...rest] = splitMessage(await chat.reply(incoming), MAX_LENGTH);
			await message.reply({ content: first!, failIfNotExists: false });
			for (const part of rest) await channel.send(part);
		} finally {
			stopTyping();
		}
	}

	async function onCommand(command: ChatInputCommandInteraction) {
		if (command.commandName === "id") {
			const ids = [`Your ID: ${command.user.id}`, `This channel's ID: ${command.channelId}`, ...(command.guildId ? [`This server's ID: ${command.guildId}`] : [])];
			await command.reply({ content: ids.join("\n"), flags: MessageFlags.Ephemeral });
		} else if (command.commandName === "reset") {
			// It may wait for an answer to finish, and Discord wants a reply within 3 seconds.
			await command.deferReply();
			await command.editReply(
				await chat.reset({
					network: "discord",
					userId: command.user.id,
					userName: command.user.displayName,
					chatId: command.channelId,
					groupIds: groupIds(command),
					shared: !!command.guildId,
				}),
			);
		}
	}

	client.on(Events.MessageCreate, (message) => {
		if (!stopping) replies.run("discord", () => onMessage(message));
	});
	client.on(Events.InteractionCreate, (interaction) => {
		if (!stopping && interaction.isChatInputCommand()) replies.run("discord", () => onCommand(interaction));
	});
	client.on(Events.Error, (e) => console.error(`discord: ${e.message}`));
	client.on(Events.ShardReconnecting, () => console.log("discord: connection lost, reconnecting"));
	client.on(Events.ShardResume, () => console.log("discord: reconnected"));
	client.on(Events.ShardDisconnect, (e) => onFatal(new FatalError(`Discord closed the connection for good (code ${e.code}). If the token was reset, set the new one in DISCORD_TOKEN.`)));
	client.on(Events.Invalidated, () => onFatal(new FatalError("Discord ended the bot's session. Restarting should fix it.")));

	const ready = new Promise((resolve) => client.once(Events.ClientReady, resolve));
	for (let delay = 1000; ; delay = Math.min(delay * 2, 30_000)) {
		try {
			await client.login(token);
			break;
		} catch (e) {
			const err = e as Error & { code?: string };
			if (err.code === DiscordjsErrorCodes.TokenInvalid) {
				throw new FatalError("Discord refused DISCORD_TOKEN. Copy the token again from discord.com/developers/applications (Bot tab, Reset Token).");
			}
			console.error(`discord: can't connect (${err.message}), trying again in ${delay / 1000}s`);
			await sleep(delay);
		}
	}
	await ready;
	client.on(Events.ShardReady, () => console.log("discord: reconnected"));
	await client.application!.commands.set(COMMANDS).catch((e: Error) => console.error(`discord: couldn't register /reset and /id: ${e.message}`));
	console.log(`discord: connected as ${client.user!.tag}, in ${client.guilds.cache.size} servers`);
	if (!client.guilds.cache.size) console.log(`discord: add it to a server: https://discord.com/oauth2/authorize?client_id=${client.application!.id}&scope=bot+applications.commands&permissions=274877975552`);

	return {
		name: "discord",
		// Not client.isReady() or client.ws.status: they stay ready while reconnecting.
		connected: () => client.ws.shards.size > 0 && client.ws.shards.every((shard) => shard.status === Status.Ready),
		async stop() {
			stopping = true;
		},
		idle: replies.idle,
		close: () => client.destroy(),
	};
}
