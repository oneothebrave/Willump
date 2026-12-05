import { readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createCameraFrameReceiver } from "./camera-frame-receiver.mjs";
import { detectPoseLandmarks } from "./pose-landmark-client.mjs";

const requiredLandmarks = [
  "nose",
  "leftEye",
  "rightEye",
  "leftEar",
  "rightEar",
  "leftShoulder",
  "rightShoulder",
];

export const postureCalibrationStages = Object.freeze([
  Object.freeze({ name: "normal", samples: 20, instruction: "保持自然坐直并目视前方" }),
  Object.freeze({ name: "mildForward", samples: 20, instruction: "轻微头前倾，不要低头" }),
  Object.freeze({ name: "chinDown", samples: 10, instruction: "保持身体不动，只低头" }),
  Object.freeze({ name: "yawRight", samples: 10, instruction: "保持身体不动，只向右转头" }),
  Object.freeze({ name: "yawLeft", samples: 10, instruction: "保持身体不动，只向左转头" }),
]);

const baseFeatureNames = [
  "earX",
  "eyeX",
  "noseX",
  "earY",
  "eyeY",
  "noseY",
  "earZ",
  "eyeZ",
  "noseZ",
  "noseEarX",
  "noseEarY",
  "eyeScale",
  "earScale",
  "shoulderSlope",
  "eyeYaw",
  "earYaw",
  "noseEyeRatio",
  "noseEarRatio",
  "eyeDepthYaw",
  "earDepthYaw",
];
const settlingSamples = 2;

function midpoint(left, right) {
  return {
    x: (left.x + right.x) / 2,
    y: (left.y + right.y) / 2,
    z: (left.z + right.z) / 2,
  };
}

function quantile(values, fraction) {
  const sorted = [...values].sort((left, right) => left - right);
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const weight = position - lower;
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}

function summarize(values) {
  const median = quantile(values, 0.5);
  return {
    median,
    mad: quantile(
      values.map((value) => Math.abs(value - median)),
      0.5,
    ),
    p10: quantile(values, 0.1),
    p90: quantile(values, 0.9),
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

export function extractPostureCalibrationFeatures(pose) {
  const usable =
    pose.poseDetected &&
    requiredLandmarks.every(
      (name) =>
        pose.landmarks[name]?.image.visibility >= 0.8 && pose.landmarks[name].image.presence >= 0.8,
    );
  if (!usable) {
    return undefined;
  }

  const landmarks = pose.landmarks;
  const leftShoulder = landmarks.leftShoulder.image;
  const rightShoulder = landmarks.rightShoulder.image;
  const shoulder = midpoint(leftShoulder, rightShoulder);
  const shoulderWidth = Math.hypot(
    leftShoulder.x - rightShoulder.x,
    leftShoulder.y - rightShoulder.y,
  );
  if (shoulderWidth === 0) {
    return undefined;
  }

  const ear = midpoint(landmarks.leftEar.image, landmarks.rightEar.image);
  const eye = midpoint(landmarks.leftEye.image, landmarks.rightEye.image);
  const nose = landmarks.nose.image;
  const leftEyeDistance = Math.hypot(
    nose.x - landmarks.leftEye.image.x,
    nose.y - landmarks.leftEye.image.y,
  );
  const rightEyeDistance = Math.hypot(
    nose.x - landmarks.rightEye.image.x,
    nose.y - landmarks.rightEye.image.y,
  );
  const leftEarDistance = Math.hypot(
    nose.x - landmarks.leftEar.image.x,
    nose.y - landmarks.leftEar.image.y,
  );
  const rightEarDistance = Math.hypot(
    nose.x - landmarks.rightEar.image.x,
    nose.y - landmarks.rightEar.image.y,
  );
  const normalizeX = (point) => (point.x - shoulder.x) / shoulderWidth;
  const normalizeY = (point) => (shoulder.y - point.y) / shoulderWidth;
  const normalizeZ = (point) => (point.z - shoulder.z) / shoulderWidth;
  const features = {
    earX: normalizeX(ear),
    eyeX: normalizeX(eye),
    noseX: normalizeX(nose),
    earY: normalizeY(ear),
    eyeY: normalizeY(eye),
    noseY: normalizeY(nose),
    earZ: normalizeZ(ear),
    eyeZ: normalizeZ(eye),
    noseZ: normalizeZ(nose),
    noseEarX: (nose.x - ear.x) / shoulderWidth,
    noseEarY: (ear.y - nose.y) / shoulderWidth,
    eyeScale:
      Math.hypot(
        landmarks.leftEye.image.x - landmarks.rightEye.image.x,
        landmarks.leftEye.image.y - landmarks.rightEye.image.y,
      ) / shoulderWidth,
    earScale:
      Math.hypot(
        landmarks.leftEar.image.x - landmarks.rightEar.image.x,
        landmarks.leftEar.image.y - landmarks.rightEar.image.y,
      ) / shoulderWidth,
    shoulderSlope: (rightShoulder.y - leftShoulder.y) / shoulderWidth,
    eyeYaw:
      (leftEyeDistance - rightEyeDistance) / Math.max(leftEyeDistance + rightEyeDistance, 0.001),
    earYaw:
      (leftEarDistance - rightEarDistance) / Math.max(leftEarDistance + rightEarDistance, 0.001),
    noseEyeRatio:
      (nose.x - eye.x) /
      Math.max(Math.abs(landmarks.leftEye.image.x - landmarks.rightEye.image.x), 0.001),
    noseEarRatio:
      (nose.x - ear.x) /
      Math.max(Math.abs(landmarks.leftEar.image.x - landmarks.rightEar.image.x), 0.001),
    eyeDepthYaw: (landmarks.leftEye.image.z - landmarks.rightEye.image.z) / shoulderWidth,
    earDepthYaw: (landmarks.leftEar.image.z - landmarks.rightEar.image.z) / shoulderWidth,
  };

  return features;
}

export function buildPostureCalibrationReport(samplesByStage) {
  const featureNames = baseFeatureNames;
  const settledSamples = Object.fromEntries(
    postureCalibrationStages.map(({ name }) => [name, samplesByStage[name].slice(settlingSamples)]),
  );
  const stageSummaries = Object.fromEntries(
    postureCalibrationStages.map(({ name: stageName }) => [
      stageName,
      Object.fromEntries(
        featureNames.map((featureName) => [
          featureName,
          summarize(settledSamples[stageName].map((sample) => sample[featureName])),
        ]),
      ),
    ]),
  );
  const trainingSamples = Object.fromEntries(
    postureCalibrationStages.map(({ name }) => [
      name,
      settledSamples[name].filter((_, index) => index % 2 === 0),
    ]),
  );
  const evaluationSamples = Object.fromEntries(
    postureCalibrationStages.map(({ name }) => [
      name,
      settledSamples[name].filter((_, index) => index % 2 === 1),
    ]),
  );
  const trainingSummaries = Object.fromEntries(
    ["normal", "mildForward"].map((stageName) => [
      stageName,
      Object.fromEntries(
        featureNames.map((featureName) => [
          featureName,
          summarize(trainingSamples[stageName].map((sample) => sample[featureName])),
        ]),
      ),
    ]),
  );
  const normalCenter = trainingSummaries.normal;
  const scales = Object.fromEntries(
    featureNames.map((name) => [name, Math.max(normalCenter[name].mad * 1.4826, 0.001)]),
  );
  const rawDirection = Object.fromEntries(
    featureNames.map((name) => [
      name,
      (trainingSummaries.mildForward[name].median - normalCenter[name].median) / scales[name],
    ]),
  );
  const directionLength = Math.hypot(...Object.values(rawDirection));
  const direction = Object.fromEntries(
    featureNames.map((name) => [
      name,
      directionLength === 0 ? 0 : rawDirection[name] / directionLength,
    ]),
  );
  const scores = Object.fromEntries(
    postureCalibrationStages.map(({ name: stageName }) => [
      stageName,
      evaluationSamples[stageName].map((sample) =>
        featureNames.reduce(
          (score, name) =>
            score + ((sample[name] - normalCenter[name].median) / scales[name]) * direction[name],
          0,
        ),
      ),
    ]),
  );
  const scoreSummaries = Object.fromEntries(
    postureCalibrationStages.map(({ name }) => [name, summarize(scores[name])]),
  );
  const classGap = scoreSummaries.mildForward.p10 - scoreSummaries.normal.p90;
  const threshold =
    classGap > 0 ? (scoreSummaries.mildForward.p10 + scoreSummaries.normal.p90) / 2 : undefined;
  const negativeConflict =
    threshold !== undefined &&
    ["chinDown", "yawRight", "yawLeft"].some((name) => scoreSummaries[name].p90 >= threshold);
  const trainingExtrema = Object.fromEntries(
    postureCalibrationStages.map(({ name }) => [
      name,
      {
        noseEarXMin: Math.min(...trainingSamples[name].map((sample) => sample.noseEarX)),
        noseEarXMax: Math.max(...trainingSamples[name].map((sample) => sample.noseEarX)),
        noseYMin: Math.min(...trainingSamples[name].map((sample) => sample.noseY)),
        noseYMax: Math.max(...trainingSamples[name].map((sample) => sample.noseY)),
      },
    ]),
  );
  const ruleGaps = {
    forwardOffset:
      Math.min(
        trainingExtrema.normal.noseEarXMin,
        trainingExtrema.chinDown.noseEarXMin,
        trainingExtrema.yawRight.noseEarXMin,
      ) - trainingExtrema.mildForward.noseEarXMax,
    naturalHeight:
      Math.min(trainingExtrema.normal.noseYMin, trainingExtrema.yawLeft.noseYMin) -
      trainingExtrema.mildForward.noseYMax,
  };
  const noseEarXMax =
    ruleGaps.forwardOffset > 0
      ? (trainingExtrema.mildForward.noseEarXMax +
          Math.min(
            trainingExtrema.normal.noseEarXMin,
            trainingExtrema.chinDown.noseEarXMin,
            trainingExtrema.yawRight.noseEarXMin,
          )) /
        2
      : undefined;
  const noseYMax =
    ruleGaps.naturalHeight > 0
      ? (trainingExtrema.mildForward.noseYMax +
          Math.min(trainingExtrema.normal.noseYMin, trainingExtrema.yawLeft.noseYMin)) /
        2
      : undefined;
  const ruleMatches = (sample) =>
    noseEarXMax !== undefined &&
    noseYMax !== undefined &&
    sample.noseEarX <= noseEarXMax &&
    sample.noseY <= noseYMax;
  const ruleValidation = Object.fromEntries(
    postureCalibrationStages.map(({ name }) => [
      name,
      {
        matched: settledSamples[name].filter(ruleMatches).length,
        total: settledSamples[name].length,
        heldOutMatched: evaluationSamples[name].filter(ruleMatches).length,
        heldOutTotal: evaluationSamples[name].length,
      },
    ]),
  );
  const ruleSeparatesHeldOut =
    ruleValidation.mildForward.heldOutMatched === ruleValidation.mildForward.heldOutTotal &&
    ["normal", "chinDown", "yawRight", "yawLeft"].every(
      (name) => ruleValidation[name].heldOutMatched === 0,
    );
  const candidateRule = {
    kind: "nose-ear-offset-with-height-guard",
    noseEarXMax,
    noseYMax,
    gaps: ruleGaps,
    validation: ruleValidation,
    verdict:
      ruleGaps.forwardOffset <= 0 || ruleGaps.naturalHeight <= 0
        ? "overlap"
        : !ruleSeparatesHeldOut
          ? "negative-conflict"
          : "separable",
  };

  return {
    evaluation: "alternating-held-out",
    settlingSamplesIgnored: settlingSamples,
    featureNames,
    stageSummaries,
    direction,
    scoreSummaries,
    classGap,
    threshold,
    linearVerdict:
      threshold === undefined ? "overlap" : negativeConflict ? "negative-conflict" : "separable",
    candidateRule,
    verdict: candidateRule.verdict,
  };
}

async function main() {
  const outputPath = resolve(".tmp/mediapipe/posture-calibration.json");
  if (process.argv[2] === "--rebuild") {
    const calibration = await readFile(outputPath, "utf8").then(JSON.parse);
    calibration.report = buildPostureCalibrationReport(calibration.samples);
    await writeFile(outputPath, `${JSON.stringify(calibration, null, 2)}\n`, { mode: 0o600 });
    console.log(`[posture-calibration] report=${outputPath} verdict=${calibration.report.verdict}`);
    return;
  }

  const samplesByStage = Object.fromEntries(postureCalibrationStages.map(({ name }) => [name, []]));
  let activeStage;
  let resolveStage;
  let calibrationRun;
  let stopping = false;
  let rejectProcessing;
  const processingFailure = new Promise((_, reject) => {
    rejectProcessing = reject;
  });
  let processing = Promise.resolve();
  const receiver = createCameraFrameReceiver({
    expectedFrames: Number.MAX_SAFE_INTEGER,
    consumeFrame(frame, { run }) {
      if (calibrationRun !== undefined && run !== calibrationRun) {
        throw new Error("camera restarted during posture calibration; discard this calibration");
      }
      calibrationRun = run;
      if (activeStage === undefined) {
        return;
      }
      const stage = activeStage;
      const capturedFrame = Buffer.from(frame);
      processing = processing.then(async () => {
        const samples = samplesByStage[stage.name];
        if (stopping || samples.length >= stage.samples) {
          return;
        }
        const features = extractPostureCalibrationFeatures(
          await detectPoseLandmarks(capturedFrame),
        );
        if (features === undefined) {
          console.log(`[posture-calibration] stage=${stage.name} rejected=low-confidence`);
          return;
        }
        samples.push(features);
        console.log(
          `[posture-calibration] stage=${stage.name} usable=${samples.length}/${stage.samples}`,
        );
        if (samples.length === stage.samples) {
          resolveStage();
        }
      });
      processing.then(undefined, rejectProcessing);
    },
  });
  const input = createInterface({ input: process.stdin, output: process.stdout });
  const address = await receiver.listen();
  console.log(`[posture-calibration] listening=${address.address}:${address.port}`);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("posture calibration timed out")), 10 * 60 * 1000);
  });
  try {
    for (const stage of postureCalibrationStages) {
      await input.question(
        `[posture-calibration] ${stage.instruction}；准备好后按 Enter 开始采集 ${stage.samples} 帧\n`,
      );
      activeStage = stage;
      const stageDone = new Promise((resolve) => {
        resolveStage = resolve;
      });
      await Promise.race([stageDone, receiver.done, processingFailure, timeout]);
      activeStage = undefined;
      console.log(`[posture-calibration] stage=${stage.name} complete`);
    }

    const report = buildPostureCalibrationReport(samplesByStage);
    const output = {
      schemaVersion: 1,
      capturedAt: new Date().toISOString(),
      cameraPlacement: "left-front-45deg",
      cameraRun: calibrationRun,
      samples: samplesByStage,
      report,
    };
    await writeFile(outputPath, `${JSON.stringify(output, null, 2)}\n`, { mode: 0o600 });
    console.log(
      `[posture-calibration] report=${outputPath} verdict=${report.verdict} ` +
        `classGap=${report.classGap.toFixed(3)}`,
    );
  } finally {
    clearTimeout(timer);
    activeStage = undefined;
    stopping = true;
    input.close();
    await receiver.close();
    await processing.catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
