const FENCE = "```";

/**
 * Cuts a long reply into messages of at most `max` characters: at a blank
 * line, a line break or a space if there's one in the second half, and
 * anywhere if not. A code block that's cut is closed, and opened again in the
 * next message.
 */
export function splitMessage(text: string, max: number): string[] {
	const parts: string[] = [];
	let rest = text.trim();
	while (rest.length > max) {
		const room = max - FENCE.length - 1; // for closing a code block
		const window = rest.slice(0, room);
		let cut = Math.max(window.lastIndexOf("\n\n"), 0);
		if (cut < room / 2) cut = window.lastIndexOf("\n");
		if (cut < room / 2) cut = window.lastIndexOf(" ");
		if (cut < room / 2) cut = room;
		// Not through the middle of an emoji.
		if (/[\uD800-\uDBFF]/.test(rest[cut - 1]!)) cut--;

		let part = rest.slice(0, cut).trimEnd();
		rest = rest.slice(cut).replace(/^\s*\n|^ /, "");
		const fences = part.match(/^```.*$/gm) ?? [];
		if (fences.length % 2) {
			part += `\n${FENCE}`;
			const language = fences.at(-1)!.slice(FENCE.length).trim();
			rest = `${FENCE}${language.length <= 20 ? language : ""}\n${rest}`;
		}
		parts.push(part);
	}
	if (rest) parts.push(rest);
	return parts;
}
