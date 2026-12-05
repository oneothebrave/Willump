import test from "node:test";
import assert from "node:assert/strict";
import { createCalibratedPostureEvaluator } from "./posture-calibrated-evaluator.mjs";

const calibration = {
  schemaVersion: 1,
  report: {
    candidateRule: {
      kind: "nose-ear-offset-with-height-guard",
      verdict: "separable",
      noseEarXMax: 0.12,
      noseYMax: 0.808,
    },
  },
};

function makePose(earX, noseY, confidence = 1, noseEarX = 0.15) {
  const shoulderWidth = 0.4;
  const shoulderX = 0.6;
  const shoulderY = 0.6;
  const image = (x, y, z = 0) => ({
    x,
    y,
    z,
    visibility: confidence,
    presence: confidence,
  });
  const earCenterX = shoulderX + earX * shoulderWidth;
  return {
    poseDetected: true,
    landmarks: {
      nose: {
        image: image(
          earCenterX + noseEarX * shoulderWidth,
          shoulderY - noseY * shoulderWidth,
          -0.3,
        ),
      },
      leftEye: { image: image(earCenterX - 0.02, 0.25, -0.2) },
      rightEye: { image: image(earCenterX + 0.06, 0.25, -0.2) },
      leftEar: { image: image(earCenterX - 0.08, 0.3, -0.1) },
      rightEar: { image: image(earCenterX + 0.08, 0.3, -0.1) },
      leftShoulder: { image: image(0.4, shoulderY) },
      rightShoulder: { image: image(0.8, shoulderY) },
    },
  };
}

test("calibrated evaluator separates normal, mild forward, and chin down", () => {
  const evaluate = createCalibratedPostureEvaluator(calibration);

  assert.equal(evaluate(makePose(0.2, 0.9, 1, 0.15)).classification, "normal");
  assert.equal(evaluate(makePose(0.3, 0.7, 1, 0.1)).classification, "forward");
  assert.equal(evaluate(makePose(0.3, 0.7, 1, 0.15)).classification, "uncertain");
  assert.equal(evaluate(makePose(0.3, 0.9, 1, 0.1)).classification, "normal");
  assert.deepEqual(evaluate(makePose(0.3, 0.7, 1, 0.1)).signals, {
    forwardOffset: true,
    belowNaturalHeadHeight: true,
  });
});

test("calibrated evaluator rejects unsupported profiles and unusable poses", () => {
  assert.throws(
    () => createCalibratedPostureEvaluator({ schemaVersion: 1, report: {} }),
    /separable supported rule/,
  );
  assert.throws(
    () =>
      createCalibratedPostureEvaluator({
        ...calibration,
        report: {
          candidateRule: { ...calibration.report.candidateRule, verdict: "overlap" },
        },
      }),
    /separable supported rule/,
  );
  const evaluate = createCalibratedPostureEvaluator(calibration);
  assert.equal(evaluate(makePose(0.3, 0.9, 0.5)), undefined);
  assert.equal(evaluate({ poseDetected: false }), undefined);
});
