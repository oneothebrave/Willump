// A notification-only agy hook. Never grant elevated tools or emit model context.
import { request } from "node:http";
import { agyHookOutput, evaluateAgyHook } from "./agy-hook-payload.mjs";

const isPreToolUseArg = process.argv.includes("--event=PreToolUse");
let responsePayload = agyHookOutput(undefined, isPreToolUseArg);
const deadline = setTimeout(() => finish(), 800);
let finished = false;

function finish() {
  if (finished) {
    return;
  }
  finished = true;
  clearTimeout(deadline);
  process.stdout.write(`${JSON.stringify(responsePayload)}\n`, () => process.exit(0));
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
    const { event, output } = evaluateAgyHook(raw, { isPreToolUse: isPreToolUseArg });
    responsePayload = output;
    const body = JSON.stringify(event);
    const req = request(
      {
        hostname: "127.0.0.1",
        port: Number(process.env.AGENT_INDICATOR_HOOK_PORT ?? 8788),
        path: "/hook",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
        timeout: 300,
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
