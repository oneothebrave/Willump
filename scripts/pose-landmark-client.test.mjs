import test from "node:test";
import assert from "node:assert/strict";
import { detectPoseLandmarks } from "./pose-landmark-client.mjs";

test("pose landmark client reports worker stderr when it exits before reading the frame", async () => {
  await assert.rejects(
    detectPoseLandmarks(Buffer.alloc(320 * 240 * 2), {
      command: process.execPath,
      args: ["-e", 'process.stderr.write("model missing\\n"); process.exit(2)'],
    }),
    /pose worker exited 2: model missing/,
  );
});
