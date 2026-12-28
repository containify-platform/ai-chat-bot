import type { Message } from "./llm.ts";

/** What the store needs from Postgres: a pg Pool, or PGlite in the tests. */
export type Db = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> };

const SCHEMA = [
	`create table if not exists messages (
		id bigint generated always as identity primary key,
		chat text not null,
		role text not null,
		content text not null,
		created_at timestamptz not null default now()
	)`,
	`create index if not exists messages_chat on messages (chat, id)`,
	`create table if not exists questions (
		id bigint generated always as identity primary key,
		user_id text not null,
		asked_at timestamptz not null default now()
	)`,
	`create index if not exists questions_asked_at on questions (asked_at)`,
];

export class Store {
	private readonly db: Db;
	constructor(db: Db) {
		this.db = db;
	}

	async migrate() {
		for (const sql of SCHEMA) await this.db.query(sql);
	}

	/** The chat's last messages, oldest first. */
	async history(chat: string, limit: number): Promise<Message[]> {
		const { rows } = await this.db.query("select role, content from messages where chat = $1 order by id desc limit $2", [chat, limit]);
		return rows.reverse();
	}

	/** Saves a question and its answer, and drops what no longer fits the limit. */
	async remember(chat: string, question: string, answer: string, limit: number) {
		await this.db.query("insert into messages (chat, role, content) values ($1, 'user', $2), ($1, 'assistant', $3)", [chat, question, answer]);
		await this.db.query("delete from messages where chat = $1 and id not in (select id from messages where chat = $1 order by id desc limit $2)", [chat, limit]);
	}

	async forget(chat: string) {
		await this.db.query("delete from messages where chat = $1", [chat]);
	}

	/**
	 * Counts a question against the limits, or says which one it's over. The
	 * question is added before counting, so two at once can't both take the
	 * last place.
	 */
	async admit(user: string, limits: { userHourly: number; daily: number }): Promise<"ok" | "user" | "daily"> {
		const { rows } = await this.db.query("insert into questions (user_id) values ($1) returning id", [user]);
		await this.db.query("delete from questions where asked_at < now() - interval '24 hours'");
		const counted = await this.db.query(
			"select count(*)::int as daily, (count(*) filter (where user_id = $1 and asked_at > now() - interval '1 hour'))::int as hourly from questions",
			[user],
		);
		const { daily, hourly } = counted.rows[0];
		const over = limits.userHourly && hourly > limits.userHourly ? "user" : limits.daily && daily > limits.daily ? "daily" : "ok";
		if (over !== "ok") await this.db.query("delete from questions where id = $1", [rows[0].id]);
		return over;
	}
}
