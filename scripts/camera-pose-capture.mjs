import { writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import { createCameraFrameReceiver } from "./camera-frame-receiver.mjs";
import { detectPoseLandmarks } from "./pose-landmark-client.mjs";

const landmarkNames = ["nose", "leftEar", "rightEar", "leftShoulder", "rightShoulder"];
const spaces = ["image", "world"];
const fields = ["x", "y", "z", "visibility", "presence"];

export function acceptPoseForRun(state, run, pose) {
  if (state.run !== run) {
    state.run = run;
    state.poses.length = 0;
  }
  state.poses.push(pose);
}

export function summarizePoseBaseline(poses) {
  const usablePoses = poses.filter(
    (pose) =>
      pose.poseDetected &&
      landmarkNames.every(
        (name) =>
          pose.landmarks[name].image.visibility >= 0.8 &&
          pose.landmarks[name].image.presence >= 0.8,
      ),
  );
  if (usablePoses.length < 8) {
    throw new Error(`posture baseline requires 8 usable poses, got ${usablePoses.length}`);
  }

  const landmarks = {};
  for (const name of landmarkNames) {
    landmarks[name] = {};
    for (const space of spaces) {
      landmarks[name][space] = {};
      for (const field of fields) {
        const values = usablePoses
          .map((pose) => pose.landmarks[name][space][field])
          .sort((left, right) => left - right);
        const middle = Math.floor(values.length / 2);
        landmarks[name][space][field] =
          values.length % 2 === 0 ? (values[middle - 1] + values[middle]) / 2 : values[middle];
      }
    }
  }

  return {
    samples: { received: poses.length, usable: usablePoses.length },
    landmarks,
  };
}

async function main() {
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const sampleType = process.argv[2] ?? "baseline";
  if (sampleType !== "baseline" && sampleType !== "forward") {
    throw new Error(`camera pose sample must be baseline or forward, got: ${sampleType}`);
  }
  const poseState = { run: undefined, poses: [] };
  const receiver = createCameraFrameReceiver({
    expectedFrames: 10,
    async consumeFrame(frame, { run }) {
      acceptPoseForRun(poseState, run, await detectPoseLandmarks(frame));
    },
  });

  const address = await receiver.listen();
  console.log(`[camera-pose] listening=${address.address}:${address.port}`);
  let timer;
  try {
    const summary = await Promise.race([
      receiver.done,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("camera pose capture timed out")), 90000);
      }),
    ]);
    const baseline = {
      schemaVersion: 1,
      capturedAt: new Date().toISOString(),
      cameraPlacement: "left-front-45deg",
      sampleType,
      ...summarizePoseBaseline(poseState.poses),
    };
    const outputPath = resolve(projectRoot, `.tmp/mediapipe/posture-${sampleType}.json`);
    await writeFile(outputPath, `${JSON.stringify(baseline, null, 2)}\n`, { mode: 0o600 });
    console.log(`[camera-pose] frames=${summary.receivedFrames} bytes=${summary.bytes}`);
    console.log(
      `[camera-pose] baseline=${outputPath} usable=${baseline.samples.usable}/${baseline.samples.received}`,
    );
  } finally {
    clearTimeout(timer);
    await receiver.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
