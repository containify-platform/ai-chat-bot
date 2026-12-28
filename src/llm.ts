import type { Config } from "./config.ts";

export type Message = { role: "system" | "user" | "assistant"; content: string };

/** Asks the API for the next message. Errors say what went wrong, for the log; they never hold the key. */
export async function complete(llm: Config["llm"], messages: Message[]): Promise<string> {
	let res: Response;
	try {
		res = await fetch(`${llm.baseUrl}/chat/completions`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(llm.apiKey && { authorization: `Bearer ${llm.apiKey}` }),
			},
			body: JSON.stringify({ model: llm.model, messages }),
			signal: AbortSignal.timeout(llm.timeoutMs),
		});
	} catch (e) {
		const err = e as Error & { cause?: { code?: string; message?: string } };
		if (err.name === "TimeoutError") throw new Error(`LLM API gave no answer in ${llm.timeoutMs / 1000} seconds (LLM_TIMEOUT_SEC)`);
		throw new Error(`can't reach the LLM API at ${llm.baseUrl}: ${err.cause?.code ?? err.cause?.message ?? err.message}`);
	}

	const body = await res.text();
	if (!res.ok) {
		const hint = { 401: " (check LLM_API_KEY)", 404: " (check LLM_BASE_URL and LLM_MODEL)", 429: " (rate limit or no credit left)" }[res.status] ?? "";
		// Some APIs quote the key they refused back at you.
		const detail = llm.apiKey ? body.replaceAll(llm.apiKey, "***") : body;
		throw new Error(`LLM API answered ${res.status}${hint}: ${detail.slice(0, 300)}`);
	}
	let content: unknown;
	try {
		content = JSON.parse(body).choices?.[0]?.message?.content;
	} catch {
		throw new Error("LLM API didn't answer with JSON (does LLM_BASE_URL end in /v1?)");
	}
	if (typeof content !== "string" || !content.trim()) throw new Error("LLM API answered with an empty message");
	return content.trim();
}
