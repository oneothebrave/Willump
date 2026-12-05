import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPostureCalibrationReport,
  extractPostureCalibrationFeatures,
  postureCalibrationStages,
} from "./posture-calibration.mjs";

const landmarkNames = [
  "nose",
  "leftEye",
  "rightEye",
  "leftEar",
  "rightEar",
  "leftShoulder",
  "rightShoulder",
];

function makePose() {
  const points = {
    nose: [0.6, 0.2, -0.3],
    leftEye: [0.52, 0.25, -0.2],
    rightEye: [0.6, 0.25, -0.2],
    leftEar: [0.48, 0.3, -0.1],
    rightEar: [0.64, 0.3, -0.1],
    leftShoulder: [0.4, 0.6, 0],
    rightShoulder: [0.8, 0.6, 0],
  };
  return {
    poseDetected: true,
    landmarks: Object.fromEntries(
      landmarkNames.map((name) => [
        name,
        {
          image: {
            x: points[name][0],
            y: points[name][1],
            z: points[name][2],
            visibility: 0.99,
            presence: 0.99,
          },
        },
      ]),
    ),
  };
}

function makeFeatureSample(offset) {
  return {
    earX: offset,
    eyeX: offset * 0.9,
    noseX: offset * 1.1,
    earY: offset * 0.8,
    eyeY: offset * 0.7,
    noseY: offset * 0.6,
    earZ: offset * 1.2,
    eyeZ: offset * 1.1,
    noseZ: offset * 1.3,
    noseEarX: offset * 0.2,
    noseEarY: offset * 0.3,
    eyeScale: 1 + offset * 0.1,
    earScale: 1 + offset * 0.15,
    shoulderSlope: offset * 0.05,
    eyeYaw: offset * 0.2,
    earYaw: offset * 0.25,
    noseEyeRatio: offset * 0.3,
    noseEarRatio: offset * 0.35,
    eyeDepthYaw: offset * 0.4,
    earDepthYaw: offset * 0.45,
  };
}

function makeStages() {
  return Object.fromEntries(
    postureCalibrationStages.map(({ name, samples }) => {
      const center = {
        normal: 0,
        mildForward: 1,
        chinDown: -0.2,
        yawRight: 0.1,
        yawLeft: -0.1,
      }[name];
      const ruleCenter = {
        normal: { noseEarX: 0.3, noseY: 0.3 },
        mildForward: { noseEarX: 0.1, noseY: 0.1 },
        chinDown: { noseEarX: 0.3, noseY: 0.1 },
        yawRight: { noseEarX: 0.3, noseY: 0.1 },
        yawLeft: { noseEarX: 0.1, noseY: 0.3 },
      }[name];
      return [
        name,
        Array.from({ length: samples }, (_, index) => ({
          ...makeFeatureSample(center + (index - samples / 2) * 0.001),
          noseEarX: ruleCenter.noseEarX + index * 0.0001,
          noseY: ruleCenter.noseY + index * 0.0001,
        })),
      ];
    }),
  );
}

test("calibration extracts normalized image features without raw landmarks", () => {
  const features = extractPostureCalibrationFeatures(makePose());

  assert.ok(features);
  assert.ok(Math.abs(features.noseX) < Number.EPSILON * 2);
  assert.ok(Math.abs(features.earY - 0.75) < Number.EPSILON);
  assert.deepEqual(Object.keys(features).sort(), [
    "earDepthYaw",
    "earScale",
    "earX",
    "earY",
    "earYaw",
    "earZ",
    "eyeDepthYaw",
    "eyeScale",
    "eyeX",
    "eyeY",
    "eyeYaw",
    "eyeZ",
    "noseEarRatio",
    "noseEarX",
    "noseEarY",
    "noseEyeRatio",
    "noseX",
    "noseY",
    "noseZ",
    "shoulderSlope",
  ]);
});

test("calibration rejects missing and low-confidence required landmarks", () => {
  const missing = makePose();
  delete missing.landmarks.leftEye;
  const lowConfidence = makePose();
  lowConfidence.landmarks.rightEar.image.visibility = 0.5;

  assert.equal(extractPostureCalibrationFeatures({ poseDetected: false }), undefined);
  assert.equal(extractPostureCalibrationFeatures(missing), undefined);
  assert.equal(extractPostureCalibrationFeatures(lowConfidence), undefined);
});

test("calibration report finds a robust gap and rejects conflicting negatives", () => {
  const separated = buildPostureCalibrationReport(makeStages());
  const conflictingStages = makeStages();
  conflictingStages.chinDown[3].noseEarX = 0.1;
  const conflicting = buildPostureCalibrationReport(conflictingStages);

  assert.equal(separated.verdict, "separable");
  assert.equal(separated.evaluation, "alternating-held-out");
  assert.equal(separated.settlingSamplesIgnored, 2);
  assert.ok(separated.classGap > 0);
  assert.ok(Number.isFinite(separated.threshold));
  assert.equal(separated.candidateRule.verdict, "separable");
  assert.deepEqual(separated.candidateRule.validation.normal, {
    matched: 0,
    total: 18,
    heldOutMatched: 0,
    heldOutTotal: 9,
  });
  assert.equal(separated.candidateRule.validation.mildForward.matched, 18);
  assert.equal(conflicting.verdict, "negative-conflict");
});

test("calibration report fails closed when normal and mild samples overlap", () => {
  const stages = makeStages();
  for (const [index, sample] of stages.mildForward.entries()) {
    sample.noseEarX = stages.normal[index].noseEarX;
  }
  const report = buildPostureCalibrationReport(stages);

  assert.equal(report.verdict, "overlap");
  assert.equal(report.candidateRule.noseEarXMax, undefined);
});
