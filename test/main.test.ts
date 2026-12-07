/**
 * End-to-end tests of the server entry point: `server/main.ts` is started as a
 * real process with command-line flags and probed over HTTP.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const main = join(dirname(fileURLToPath(import.meta.url)), "..", "server", "main.ts");

function serverEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const db = join(mkdtempSync(join(tmpdir(), "tree-chat-main-")), "chat.db");
  return { ...process.env, TREE_CHAT_DB: db, PORT: "", ...extra };
}

/** Start main.ts with `args`, wait for its "Tree Chat on" line, and return the URL it printed. */
async function startServer(args: string[], env: NodeJS.ProcessEnv): Promise<{ url: string; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", main, ...args], { env });
  const url = await new Promise<string>((resolve, reject) => {
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const match = /Tree Chat on (http:\/\/localhost:\d+)/.exec(output);
      if (match) resolve(match[1]);
    });
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("exit", (code) => reject(new Error(`server exited with ${code}: ${output}`)));
  });
  const stop = () =>
    new Promise<void>((resolve) => {
      child.on("exit", () => resolve());
      child.kill("SIGTERM");
    });
  return { url, stop };
}

async function assertServes(args: string[], env: NodeJS.ProcessEnv, expectedPort?: number): Promise<void> {
  const { url, stop } = await startServer(args, env);
  try {
    const port = Number(new URL(url).port);
    if (expectedPort !== undefined) assert.equal(port, expectedPort);
    const response = await fetch(`http://127.0.0.1:${port}/api/models`);
    assert.equal(response.status, 200);
  } finally {
    await stop();
  }
}

test("--port 0 picks a free port and the log shows the real one", async () => {
  await assertServes(["--port", "0"], serverEnv());
});

test("-p, --port=N and a leading -- (from `pnpm start -- --port N`) all set the port", async () => {
  const { url, stop } = await startServer(["--port", "0"], serverEnv());
  const free = Number(new URL(url).port);
  await stop();
  await assertServes(["-p", String(free)], serverEnv(), free);
  await assertServes([`--port=${free}`], serverEnv(), free);
  await assertServes(["--", "--port", String(free)], serverEnv(), free);
});

test("the flag wins over PORT, and PORT still works on its own", async () => {
  await assertServes(["--port", "0"], serverEnv({ PORT: "not-a-port" }));
  const { url, stop } = await startServer(["--port", "0"], serverEnv());
  const free = Number(new URL(url).port);
  await stop();
  await assertServes([], serverEnv({ PORT: String(free) }), free);
});

test("a port another program holds exits with code 1 and says so", async () => {
  const blocker = createServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  try {
    const port = (blocker.address() as AddressInfo).port;
    const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", main, "--port", String(port)], {
      env: serverEnv(),
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`Port ${port} is already in use`));
    assert.doesNotMatch(result.stderr, /EADDRINUSE/);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
});

test("bad ports and unknown flags exit with code 1 and a usage line", () => {
  for (const args of [["--port", "abc"], ["--port", "65536"], ["--port", "-1"], ["--port", ""], ["--bogus"]]) {
    const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", main, ...args], {
      env: serverEnv(),
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `args ${JSON.stringify(args)}`);
    assert.match(result.stderr, /Usage: pnpm start --port <number>/);
  }
});
