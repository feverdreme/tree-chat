/**
 * Start the Tree Chat server.
 *
 *   PORT        port to listen on (default 8787)
 *   TREE_CHAT_DB  SQLite file (default data/tree-chat.db in the project)
 *
 * When `dist/` exists (after `pnpm build`) the web app is served from it;
 * in development Vite serves the app and proxies /api here.
 */
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.ts";
import { availableModels } from "./providers.ts";
import { Store } from "./store.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dbPath = process.env.TREE_CHAT_DB || join(root, "data", "tree-chat.db");
const port = Number(process.env.PORT || 8787);
const dist = join(root, "dist");

mkdirSync(dirname(dbPath), { recursive: true });
const store = new Store(dbPath);
const models = availableModels();
const app = createApp({ store, models, staticDir: existsSync(dist) ? dist : undefined });

app.server.listen(port, "127.0.0.1", () => {
  console.log(`Tree Chat on http://localhost:${port}`);
  console.log(`Models: ${models.map((m) => m.id).join(", ")}`);
});

async function shutdown(): Promise<void> {
  await app.close();
  store.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
