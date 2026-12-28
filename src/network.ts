/** A connected bot. */
export type Network = {
	name: string;
	connected(): boolean;
	/** Stops taking new messages. */
	stop(): Promise<void>;
	/** Resolves once every reply being worked on is sent. */
	idle(): Promise<void>;
	/** Disconnects. */
	close(): Promise<void>;
};

/** Something only the owner can put right, such as a refused token: the bot logs it and exits. */
export class FatalError extends Error {}

/** Keeps "typing..." showing until the returned function is called. */
export function keepTyping(send: () => Promise<unknown>, everyMs: number): () => void {
	const tick = () => void send().catch(() => {});
	tick();
	const timer = setInterval(tick, everyMs);
	return () => clearInterval(timer);
}

/** The replies being worked on, so a shutdown can wait for them. */
export function tracker() {
	const running = new Set<Promise<void>>();
	return {
		run(name: string, work: () => Promise<void>) {
			const p = work()
				.catch((e: Error) => console.error(`${name}: couldn't send a reply: ${e.message}`))
				.finally(() => running.delete(p));
			running.add(p);
		},
		async idle() {
			while (running.size) await Promise.all(running);
		},
	};
}
