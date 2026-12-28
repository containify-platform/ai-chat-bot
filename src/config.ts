export type Config = {
	discordToken?: string;
	telegramToken?: string;
	/** Your own Bot API server, instead of api.telegram.org. */
	telegramApiRoot?: string;
	databaseUrl: string;
	llm: { baseUrl: string; apiKey?: string; model: string; timeoutMs: number };
	systemPrompt: string;
	/** Messages kept per chat, both sides counted. */
	historyMessages: number;
	/** IDs of people, Discord servers or channels, or Telegram groups. Empty: everyone. */
	allowedIds: Set<string>;
	/** Questions per person per hour, and from everyone per 24 hours. 0: no limit. */
	userHourlyLimit: number;
	dailyLimit: number;
	healthPort: number;
};

/** A setting that's missing or wrong. Its message says what to do, and is all that gets logged. */
export class ConfigError extends Error {}

export function loadConfig(env: Record<string, string | undefined>): Config {
	const get = (key: string) => env[key]?.trim() || undefined;
	const need = (key: string, what: string) => {
		const value = get(key);
		if (!value) throw new ConfigError(`${key} is not set. ${what}`);
		return value;
	};
	const count = (key: string, fallback: number, min = 0) => {
		const n = Number(get(key) ?? fallback);
		if (!Number.isInteger(n) || n < min) throw new ConfigError(`${key} must be a whole number, ${min} or more.`);
		return n;
	};

	const discordToken = get("DISCORD_TOKEN");
	const telegramToken = get("TELEGRAM_TOKEN");
	if (!discordToken && !telegramToken) {
		throw new ConfigError("No bot token. Set DISCORD_TOKEN (discord.com/developers/applications, Bot tab), TELEGRAM_TOKEN (from @BotFather), or both.");
	}

	const baseUrl = need("LLM_BASE_URL", "Set it to an OpenAI-compatible API, such as https://api.openai.com/v1.").replace(/\/+$/, "");
	if (!/^https?:\/\//.test(baseUrl) || !URL.canParse(baseUrl)) throw new ConfigError("LLM_BASE_URL must be an http:// or https:// URL, such as https://api.openai.com/v1.");

	return {
		discordToken,
		telegramToken,
		telegramApiRoot: get("TELEGRAM_API_ROOT"),
		databaseUrl: need("DATABASE_URL", "Set it to a Postgres connection string."),
		llm: {
			baseUrl,
			apiKey: get("LLM_API_KEY"),
			model: need("LLM_MODEL", "Set it to a model name your API offers."),
			timeoutMs: count("LLM_TIMEOUT_SEC", 120, 1) * 1000,
		},
		systemPrompt: get("SYSTEM_PROMPT") ?? "You are a helpful assistant in a chat app. Keep answers short.",
		historyMessages: count("HISTORY_MESSAGES", 20),
		allowedIds: new Set((get("ALLOWED_IDS") ?? "").split(/[\s,]+/).filter(Boolean)),
		userHourlyLimit: count("USER_HOURLY_LIMIT", 20),
		dailyLimit: count("DAILY_LIMIT", 500),
		healthPort: count("HEALTH_PORT", 8080, 1),
	};
}
