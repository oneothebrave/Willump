import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocket } from "ws";
import { bridgeSettings } from "./indicator.mjs";

export function parseCaptureSeconds(arg = "60") {
  const seconds = Number(arg);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) {
    throw new Error("Usage: npm run events:capture -- <seconds 1–3600>");
  }
  return seconds;
}

export function captureStatusEvents({
  durationMs,
  env = process.env,
  log = console.log,
  registerSignal = false,
}) {
  const { port, probeHost } = bridgeSettings(env);
  const directory = fileURLToPath(new URL("../.tmp/events/", import.meta.url));
  mkdirSync(directory, { recursive: true });
  const stamp = `${new Date().toISOString().replaceAll(":", "-")}-${randomUUID().slice(0, 8)}`;
  const outputPath = join(directory, `${stamp}.jsonl`);
  const host = probeHost.includes(":") ? `[${probeHost}]` : probeHost;

  return new Promise((resolveCapture) => {
    const socket = new WebSocket(`ws://${host}:${port}/status`, { maxPayload: 65536 });
    let recordCount = 0;
    let finished = false;
    let exitCode = 0;

    function finish(reason) {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      if (registerSignal) {
        process.off("SIGINT", onSigint);
      }
      socket.terminate();
      appendFileSync(
        outputPath,
        JSON.stringify({ summary: true, reason, count: recordCount }) + "\n",
      );
      log(`[events] ${recordCount} records: ${outputPath}`);
      resolveCapture({ outputPath, count: recordCount, reason, exitCode });
    }

    function onSigint() {
      finish("interrupted");
    }

    if (registerSignal) {
      process.on("SIGINT", onSigint);
    }

    const timer = setTimeout(() => finish("duration"), durationMs);

    socket.on("message", (data) => {
      try {
        const message = JSON.parse(data.toString());
        let publicMessage = null;
        if (message.kind === "bridge.hello") {
          publicMessage = { kind: message.kind, version: message.version, source: message.source };
        } else if (message.kind === "agent.event") {
          publicMessage = {
            kind: message.kind,
            type: message.event?.type,
            origin: message.event?.origin,
            at: message.event?.at,
          };
        }
        if (publicMessage) {
          appendFileSync(
            outputPath,
            JSON.stringify({ receivedAt: Date.now(), ...publicMessage }) + "\n",
          );
          recordCount++;
        }
      } catch {
        /* Never dump raw messages or private details. */
      }
    });

    socket.on("error", () => {
      exitCode = 1;
      finish("connection-error");
    });

    socket.on("close", () => finish("closed"));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const seconds = parseCaptureSeconds(process.argv[2] ?? 60);
  const result = await captureStatusEvents({
    durationMs: seconds * 1000,
    registerSignal: true,
  });
  if (result.exitCode !== 0) {
    process.exitCode = result.exitCode;
  }
}
