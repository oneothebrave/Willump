import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createCameraFrameReceiver } from "./camera-frame-receiver.mjs";
import { detectPoseLandmarks } from "./pose-landmark-client.mjs";
import { createCalibratedPostureEvaluator } from "./posture-calibrated-evaluator.mjs";
import { createPostureDebouncer } from "./posture-debouncer.mjs";
const reminderControlPath = "/control/posture-reminder";
const reminderControlHeader = "x-willump-control";
const reminderControlValue = "posture-reminder";

export function requestPostureReminder({ port = 8787, fetchRequest = fetch } = {}) {
  return fetchRequest(`http://127.0.0.1:${port}${reminderControlPath}`, {
    method: "POST",
    headers: { [reminderControlHeader]: reminderControlValue },
    signal: AbortSignal.timeout(3000),
  }).then(
    async (response) => {
      await response.arrayBuffer();
      return response.ok;
    },
    () => false,
  );
}

export function createPostureFrameProcessor({
  calibration,
  detectPose = detectPoseLandmarks,
  debouncer = createPostureDebouncer(),
  remind = async () => false,
  log = console.log,
}) {
  const evaluatePosture = createCalibratedPostureEvaluator(calibration);
  let currentRun;
  return async (frame, { run, sequence }) => {
    if (run !== currentRun) {
      currentRun = run;
      debouncer.reset();
    }

    const pose = await detectPose(frame);
    const evaluation = evaluatePosture(pose);
    const classification = evaluation?.classification ?? "uncertain";
    const status = debouncer.update(classification);
    const reminderTriggered = status.changed && status.shouldRemind;
    const reminderDelivered = reminderTriggered ? await remind() : undefined;
    const reason = pose.poseDetected
      ? evaluation === undefined
        ? "low-confidence"
        : "evaluated"
      : "no-pose";
    const metrics = evaluation?.metrics;
    log(
      `[posture-monitor] run=${run} sequence=${sequence} classification=${classification} ` +
        `state=${status.state} remind=${Number(status.shouldRemind)} changed=${Number(status.changed)} ` +
        `reason=${reason} delivered=${reminderDelivered === undefined ? "-" : Number(reminderDelivered)}` +
        (metrics === undefined
          ? ""
          : ` earX=${metrics.earX.toFixed(3)} noseX=${metrics.noseX.toFixed(3)} ` +
            `noseY=${metrics.noseY.toFixed(3)} ` +
            `noseEarX=${metrics.noseEarX.toFixed(3)}`),
    );
    return { classification, reason, metrics, reminderDelivered, status };
  };
}

async function main() {
  const calibrationPath = resolve(process.argv[2] ?? ".tmp/mediapipe/posture-calibration.json");
  const bridgePort = Number(process.env.AGENT_INDICATOR_PORT ?? 8787);
  if (!Number.isInteger(bridgePort) || bridgePort < 1 || bridgePort > 65535) {
    throw new Error(`Invalid AGENT_INDICATOR_PORT: ${process.env.AGENT_INDICATOR_PORT}`);
  }
  const calibration = await readFile(calibrationPath, "utf8").then(JSON.parse);
  const receiver = createCameraFrameReceiver({
    expectedFrames: Number.MAX_SAFE_INTEGER,
    consumeFrame: createPostureFrameProcessor({
      calibration,
      remind: () => requestPostureReminder({ port: bridgePort }),
    }),
  });
  const address = await receiver.listen();
  console.log(
    `[posture-monitor] listening=${address.address}:${address.port} calibration=${calibrationPath} ` +
      `reminder=127.0.0.1:${bridgePort}${reminderControlPath}`,
  );

  let stop;
  const stopped = new Promise((resolveStop) => {
    stop = resolveStop;
  });
  const stopMonitor = () => stop();
  process.once("SIGINT", stopMonitor);
  process.once("SIGTERM", stopMonitor);
  try {
    await Promise.race([receiver.done, stopped]);
  } finally {
    process.off("SIGINT", stopMonitor);
    process.off("SIGTERM", stopMonitor);
    await receiver.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
