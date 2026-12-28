import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { loadConfig } from "../src/config.ts";
import { type Db, Store } from "../src/store.ts";

export type Json = Record<string, any>;

export async function json(req: IncomingMessage): Promise<Json> {
	let body = "";
	for await (const chunk of req) body += chunk;
	return body ? JSON.parse(body) : {};
}

export async function listen(server: Server): Promise<string> {
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A chat completions API that repeats the last message back, and keeps what it was sent. */
export async function mockLlm() {
	const requests: { headers: IncomingMessage["headers"]; body: Json }[] = [];
	const llm = {
		url: "",
		requests,
		respond: (body: Json): { status: number; body: unknown } => ({
			status: 200,
			body: { choices: [{ message: { role: "assistant", content: `echo ${body.messages.at(-1).content}` } }] },
		}),
		close: () => server.close(),
	};
	const server = createServer(async (req, res) => {
		const body = await json(req);
		requests.push({ headers: req.headers, body });
		const answer = req.url === "/v1/chat/completions" ? llm.respond(body) : { status: 404, body: {} };
		res.writeHead(answer.status, { "content-type": "application/json" });
		res.end(typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body));
	});
	llm.url = `${await listen(server)}/v1`;
	return llm;
}

export async function memoryStore() {
	const db = new PGlite() as unknown as Db & { close(): Promise<void> };
	const store = new Store(db);
	await store.migrate();
	return { db, store };
}

export const config = (llmUrl: string, env: Record<string, string> = {}) =>
	loadConfig({ TELEGRAM_TOKEN: "t", DATABASE_URL: "postgres://x", LLM_BASE_URL: llmUrl, LLM_API_KEY: "sk-secret", LLM_MODEL: "test-model", ...env });

export async function until(what: () => boolean) {
	const deadline = Date.now() + 5000;
	while (!what()) {
		if (Date.now() > deadline) throw new Error("timed out waiting");
		await new Promise((r) => setTimeout(r, 10));
	}
}
