/**
 * Start the Tree Chat server.
 *
 *   --port, -p  port to listen on (overrides PORT)
 *   PORT        port to listen on (default DEFAULT_PORT, 8790)
 *   TREE_CHAT_DB  SQLite file (default data/tree-chat.db in the project)
 *
 * When `dist/` exists (after `pnpm build`) the web app is served from it;
 * in development Vite serves the app and proxies /api here.
 */
import { existsSync, mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DEFAULT_PORT } from "../shared/api.ts";
import { createApp } from "./app.ts";
import { availableModels } from "./providers.ts";
import { Store } from "./store.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dbPath = process.env.TREE_CHAT_DB || join(root, "data", "tree-chat.db");
const dist = join(root, "dist");

/**
 * Return the port to listen on: `--port`/`-p` in `args`, else the PORT
 * environment variable, else DEFAULT_PORT. A leading `--` (which `pnpm start -- ...`
 * passes through) is ignored. Throws on unknown options or a value that is
 * not a whole number from 0 to 65535.
 */
function parsePort(args: string[]): number {
  const options = { port: { type: "string", short: "p" } } as const;
  const { values } = parseArgs({ args: args[0] === "--" ? args.slice(1) : args, options });
  const text = values.port ?? (process.env.PORT || String(DEFAULT_PORT));
  if (!/^\d+$/.test(text) || Number(text) > 65535) {
    throw new Error(`Invalid port "${text}": use a whole number from 0 to 65535`);
  }
  return Number(text);
}

let port: number;
try {
  port = parsePort(process.argv.slice(2));
} catch (error) {
  console.error(`${(error as Error).message}\nUsage: pnpm start --port <number>   (or PORT=<number> pnpm start)`);
  process.exit(1);
}

mkdirSync(dirname(dbPath), { recursive: true });
const store = new Store(dbPath);
const models = availableModels();
const app = createApp({ store, models, staticDir: existsSync(dist) ? dist : undefined });

app.server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EADDRINUSE") throw error;
  console.error(`Port ${port} is already in use by another program. Stop it, or pick another port: pnpm start --port <number>`);
  process.exit(1);
});

app.server.listen(port, "127.0.0.1", () => {
  console.log(`Tree Chat on http://localhost:${(app.server.address() as AddressInfo).port}`);
  console.log(`Models: ${models.map((m) => m.id).join(", ")}`);
});

async function shutdown(): Promise<void> {
  await app.close();
  store.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
