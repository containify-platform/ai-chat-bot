# AI chat bot

[![Deploy on Containify](https://containify.cloud/deploy-button.svg)](https://containify.cloud/templates/ai-chat-bot)

A chat bot in TypeScript that runs on Discord, Telegram or both, and answers with any model behind an OpenAI-compatible API: OpenAI, OpenRouter, LiteLLM, Ollama, vLLM and others. Built with [discord.js](https://discord.js.org) and [grammY](https://grammy.dev) on Node.js 26, ready to deploy on [Containify](https://containify.cloud).

- On Discord it answers mentions, replies to its messages, and DMs. `/reset` forgets the conversation, `/id` shows your ID and the channel's.
- On Telegram it answers private messages, and in groups replies to its messages, `/ask`, and mentions if privacy mode is off. It has `/reset` and `/id` too.
- Each chat's history is kept in Postgres, up to a number of messages you choose.
- Limits per person and per day, and an optional allowlist, so other people can't run up your API bill.
- Long answers are split to fit each network's limit (2,000 characters on Discord, 4,096 on Telegram).

## Get a token

**Discord:** make an application at [discord.com/developers/applications](https://discord.com/developers/applications), open **Bot**, press **Reset Token** and copy it. The bot needs no privileged intents. Start the bot once: if it's in no server yet, its log has the link that adds it to one.

**Telegram:** send `/newbot` to [@BotFather](https://t.me/BotFather) and copy the token it answers with.

## Settings

| Variable | Default | |
| --- | --- | --- |
| `DISCORD_TOKEN` | | At least one of these two |
| `TELEGRAM_TOKEN` | | |
| `LLM_BASE_URL` | required | The API's address, up to and including `/v1`, such as `https://api.openai.com/v1` |
| `LLM_MODEL` | required | A model name that API offers |
| `LLM_API_KEY` | | Not needed for APIs without keys, such as Ollama |
| `LLM_TIMEOUT_SEC` | `120` | How long to wait for an answer |
| `DATABASE_URL` | required | A Postgres connection string. The bot creates its tables |
| `SYSTEM_PROMPT` | a short one | How the bot should behave |
| `HISTORY_MESSAGES` | `20` | Messages kept per chat, the bot's included. All of them are sent with each question |
| `ALLOWED_IDS` | everyone | IDs of people, Discord servers or channels, or Telegram groups, separated by commas |
| `USER_HOURLY_LIMIT` | `20` | Questions per person per hour. `0` is no limit |
| `DAILY_LIMIT` | `500` | Questions from everyone in 24 hours. `0` is no limit |
| `HEALTH_PORT` | `8080` | `GET /health` answers 200 while the bot is connected |
| `TELEGRAM_API_ROOT` | Telegram's | Your own [Bot API server](https://core.telegram.org/bots/api#using-a-local-bot-api-server) |

## Run locally

You need Node.js 24 or newer, and Postgres (`docker run -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17`).

```bash
npm install
cp .env.example .env   # and fill it in
npm run dev
```

`npm test` runs the tests against mock Discord, Telegram and chat completions APIs, and `npm run check` checks the types.

## Deploy on Containify

[![Deploy on Containify](https://containify.cloud/deploy-button.svg)](https://containify.cloud/templates/ai-chat-bot)

The template (`containify templates deploy ai-chat-bot`) builds this repository with its Dockerfile and adds:

- **Bot**: 1 replica, no public address, with `/health` as its health check on a private endpoint.
- **Bot DB**: Postgres 17 with a generated password and its data on a volume, reachable only over the private network.

To make it yours, fork this repository and point the Bot app's source at your fork.

## The code

| File | |
| --- | --- |
| `src/chat.ts` | What happens with a message: allowlist, limits, history, the model. The same for both networks |
| `src/discord.ts`, `src/telegram.ts` | Receiving and sending on each network, and its commands |
| `src/llm.ts` | The call to the chat completions API |
| `src/store.ts` | History and limits in Postgres |
| `src/split.ts` | Cutting long answers, without breaking code blocks |

## Notes

- Run one replica. Two would both answer on Discord, and Telegram gives messages to only one at a time. A deploy runs the old and the new one side by side for a moment: on Telegram the bot waits for the other to stop, on Discord a message sent right then can get two answers.
- On `SIGTERM` the bot stops taking messages, finishes the answers it's writing and exits, within 20 seconds.
- A refused token logs one line saying what to do, and exits with code 1.

## License

MIT

---

Made by [Containify](https://containify.cloud): deploy apps, databases and workers from a Git repo or an image, with per-second billing. [Docs](https://containify.cloud/docs) · [Templates](https://containify.cloud/templates)
