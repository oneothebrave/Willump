import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

function midpoint(left, right) {
  return {
    x: (left.x + right.x) / 2,
    y: (left.y + right.y) / 2,
    z: (left.z + right.z) / 2,
  };
}

export function comparePostureSamples(baseline, forward) {
  const baselineLeftShoulder = baseline.landmarks.leftShoulder.world;
  const baselineRightShoulder = baseline.landmarks.rightShoulder.world;
  const baselineShoulderMidpoint = midpoint(baselineLeftShoulder, baselineRightShoulder);
  const shoulderHorizontal = {
    x: baselineLeftShoulder.x - baselineRightShoulder.x,
    z: baselineLeftShoulder.z - baselineRightShoulder.z,
  };
  const horizontalLength = Math.hypot(shoulderHorizontal.x, shoulderHorizontal.z);
  if (horizontalLength === 0) {
    throw new Error("baseline shoulder axis has zero horizontal length");
  }
  const shoulderAxis = {
    x: shoulderHorizontal.x / horizontalLength,
    z: shoulderHorizontal.z / horizontalLength,
  };
  const baselineNose = baseline.landmarks.nose.world;
  let forwardAxis = { x: -shoulderAxis.z, z: shoulderAxis.x };
  const noseProjection =
    (baselineNose.x - baselineShoulderMidpoint.x) * forwardAxis.x +
    (baselineNose.z - baselineShoulderMidpoint.z) * forwardAxis.z;
  if (noseProjection < 0) {
    forwardAxis = { x: -forwardAxis.x, z: -forwardAxis.z };
  }

  const calculateMetrics = (sample) => {
    const leftShoulder = sample.landmarks.leftShoulder.world;
    const rightShoulder = sample.landmarks.rightShoulder.world;
    const shoulderMidpoint = midpoint(leftShoulder, rightShoulder);
    const earMidpoint = midpoint(sample.landmarks.leftEar.world, sample.landmarks.rightEar.world);
    const nose = sample.landmarks.nose.world;
    const shoulderWidth = Math.hypot(
      leftShoulder.x - rightShoulder.x,
      leftShoulder.y - rightShoulder.y,
      leftShoulder.z - rightShoulder.z,
    );
    const earOffset = {
      x: (earMidpoint.x - shoulderMidpoint.x) / shoulderWidth,
      y: (earMidpoint.y - shoulderMidpoint.y) / shoulderWidth,
      z: (earMidpoint.z - shoulderMidpoint.z) / shoulderWidth,
    };
    const noseOffset = {
      x: (nose.x - shoulderMidpoint.x) / shoulderWidth,
      y: (nose.y - shoulderMidpoint.y) / shoulderWidth,
      z: (nose.z - shoulderMidpoint.z) / shoulderWidth,
    };
    return {
      shoulderWidth,
      earForward: earOffset.x * forwardAxis.x + earOffset.z * forwardAxis.z,
      noseForward: noseOffset.x * forwardAxis.x + noseOffset.z * forwardAxis.z,
      earHeight: -earOffset.y,
      noseHeight: -noseOffset.y,
      earLateral: earOffset.x * shoulderAxis.x + earOffset.z * shoulderAxis.z,
      noseLateral: noseOffset.x * shoulderAxis.x + noseOffset.z * shoulderAxis.z,
    };
  };

  const baselineMetrics = calculateMetrics(baseline);
  const forwardMetrics = calculateMetrics(forward);
  return {
    forwardAxis,
    shoulderAxis,
    baseline: baselineMetrics,
    forward: forwardMetrics,
    delta: Object.fromEntries(
      Object.keys(baselineMetrics).map((name) => [
        name,
        forwardMetrics[name] - baselineMetrics[name],
      ]),
    ),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const baselinePath = resolve(".tmp/mediapipe/posture-baseline.json");
  const forwardPath = resolve(".tmp/mediapipe/posture-forward.json");
  const outputPath = resolve(".tmp/mediapipe/posture-comparison.json");
  const [baseline, forward] = await Promise.all([
    readFile(baselinePath, "utf8").then(JSON.parse),
    readFile(forwardPath, "utf8").then(JSON.parse),
  ]);
  const comparison = {
    schemaVersion: 1,
    baselineCapturedAt: baseline.capturedAt,
    forwardCapturedAt: forward.capturedAt,
    ...comparePostureSamples(baseline, forward),
  };
  await writeFile(outputPath, `${JSON.stringify(comparison, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify(comparison, null, 2));
}
