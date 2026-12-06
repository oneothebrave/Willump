import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

describe("hook listener startup failure", { concurrency: true }, () => {
  for (const source of ["agy-hooks", "codex-hooks"]) {
    test(
      `${source} listener startup failure exits with failure status`,
      { timeout: 10000 },
      async (context) => {
        const occupied = createServer();
        context.after(() => occupied.close());
        occupied.listen(0, "127.0.0.1");
        await once(occupied, "listening");
        const address = occupied.address();
        assert.ok(address && typeof address !== "string");

        const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
          cwd: fileURLToPath(new URL("../../../", import.meta.url)),
          env: {
            ...process.env,
            AGENT_INDICATOR_SOURCE: source,
            AGENT_INDICATOR_HOST: "127.0.0.1",
            AGENT_INDICATOR_PORT: "0",
            AGENT_INDICATOR_HOOK_PORT: String(address.port),
          },
          windowsHide: true,
          stdio: ["ignore", "ignore", "pipe"],
        });
        context.after(() => {
          if (child.exitCode === null) {
            child.kill();
          }
        });
        let stderr = "";
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk: string) => {
          stderr += chunk;
        });
        const [code] = await once(child, "close");
        assert.match(stderr, /EADDRINUSE/);
        assert.equal(code, 1, stderr);
      },
    );
  }
});
