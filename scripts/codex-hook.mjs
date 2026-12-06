// A notification-only hook. Never emit approval decisions or model context.
import { request } from "node:http";
import { hookPayload } from "./hook-payload.mjs";
import { identifyHookProcess } from "../shared/windows-process.mjs";

function parseHookTimeoutMs(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return 300;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 300;
}

const deadline = setTimeout(() => finish(), 800);
let finished = false;
function finish() {
  if (finished) {
    return;
  }
  finished = true;
  clearTimeout(deadline);
  process.stdout.write("{}\n", () => process.exit(0));
}
process.on("uncaughtException", finish);
process.on("unhandledRejection", finish);
let input = "";
let size = 0;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  size += Buffer.byteLength(chunk);
  if (size > 1024 * 1024) {
    finish();
    return;
  }
  input += chunk;
});
process.stdin.on("end", () => {
  try {
    const raw = JSON.parse(input);
    const event = hookPayload(raw);
    const client = identifyHookProcess();
    event.client_kind = client.kind;
    if (client.kind === "cli") {
      event.cli_process = client.identity;
    }
    const body = JSON.stringify(event);
    const req = request(
      {
        hostname: "127.0.0.1",
        port: Number(process.env.AGENT_INDICATOR_HOOK_PORT ?? 8788),
        path: "/hook",
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
        timeout: parseHookTimeoutMs(process.env.AGENT_INDICATOR_HOOK_TIMEOUT_MS),
      },
      (res) => {
        res.resume();
        res.on("end", finish);
        res.on("error", finish);
      },
    );
    req.on("error", finish);
    req.on("timeout", () => {
      req.destroy();
      finish();
    });
    req.end(body);
  } catch {
    finish();
  }
});
