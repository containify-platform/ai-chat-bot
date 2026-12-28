import { createServer } from "node:http";
import type { Network } from "./network.ts";

/** GET /health: 200 while every network the bot runs on is connected, 503 otherwise. */
export function startHealth(networks: Network[], expected: number, port: number) {
	const server = createServer((req, res) => {
		if (req.url !== "/health") return void res.writeHead(404).end();
		const state = Object.fromEntries(networks.map((n) => [n.name, n.connected()]));
		const ok = networks.length === expected && Object.values(state).every(Boolean);
		res.writeHead(ok ? 200 : 503, { "content-type": "application/json" }).end(JSON.stringify({ ok, ...state }));
	});
	server.listen(port, "::"); // IPv6 and IPv4
	return server;
}
