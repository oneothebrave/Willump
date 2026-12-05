import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePosture, postureThresholds } from "./posture-evaluator.mjs";

function makeSample(earForward, noseForward, { earHeight = 0.4, noseHeight = 0.5 } = {}) {
  const world = (x, y, z) => ({ x, y, z, visibility: 1, presence: 1 });
  return {
    landmarks: {
      nose: { world: world(0, -noseHeight * 2, noseForward * 2) },
      leftEar: { world: world(-0.25, -earHeight * 2, earForward * 2) },
      rightEar: { world: world(0.25, -earHeight * 2, earForward * 2) },
      leftShoulder: { world: world(-1, 0, 0) },
      rightShoulder: { world: world(1, 0, 0) },
    },
  };
}

const baseline = makeSample(0.08, 0.4);

test("posture evaluator detects forward movement relative to the personal baseline", () => {
  const result = evaluatePosture(baseline, makeSample(0.092, 0.427));

  assert.equal(result.classification, "forward");
  assert.deepEqual(result.thresholds, {
    earForwardDelta: 0.002,
    noseForwardDelta: 0.015,
    pitchDownDelta: -0.05,
  });
  assert.deepEqual(result.signals, {
    earForward: true,
    noseForward: true,
    pitchDown: false,
  });
});

test("posture evaluator keeps the personal baseline normal regardless of absolute position", () => {
  const naturallyForwardBaseline = makeSample(0.12, 0.45);
  const result = evaluatePosture(naturallyForwardBaseline, naturallyForwardBaseline);

  assert.equal(result.classification, "normal");
  assert.deepEqual(result.signals, {
    earForward: false,
    noseForward: false,
    pitchDown: false,
  });
});

test("posture evaluator separates the paired natural and mild-forward measurements", () => {
  const pairedBaseline = makeSample(0.096, 0.409);
  const naturalVariation = evaluatePosture(pairedBaseline, makeSample(0.104, 0.421));
  const mildForward = evaluatePosture(pairedBaseline, makeSample(0.108, 0.436));

  assert.notEqual(naturalVariation.classification, "forward");
  assert.equal(mildForward.classification, "forward");
});

test("posture evaluator detects the light-forward movement observed in device testing", () => {
  const result = evaluatePosture(baseline, makeSample(0.083, 0.422));

  assert.equal(result.classification, "forward");
  assert.deepEqual(result.signals, {
    earForward: true,
    noseForward: true,
    pitchDown: false,
  });
});

test("posture evaluator keeps backward natural variation and yaw-like movement normal", () => {
  const backwardVariation = evaluatePosture(baseline, makeSample(0.04, 0.327));
  const yawLikeMovement = evaluatePosture(baseline, makeSample(0.025, 0.349));

  assert.equal(backwardVariation.classification, "normal");
  assert.equal(yawLikeMovement.classification, "normal");
});

test("posture evaluator keeps a single forward signal uncertain", () => {
  const earOnly = evaluatePosture(baseline, makeSample(0.092, 0.41));
  const noseOnly = evaluatePosture(baseline, makeSample(0.081, 0.425));

  assert.equal(earOnly.classification, "uncertain");
  assert.equal(noseOnly.classification, "uncertain");
});

test("posture evaluator does not report downward pitch as forward movement", () => {
  const result = evaluatePosture(
    baseline,
    makeSample(0.1, 0.43, { earHeight: 0.38, noseHeight: 0.42 }),
  );

  assert.equal(result.classification, "uncertain");
  assert.equal(result.signals.earForward, true);
  assert.equal(result.signals.noseForward, true);
  assert.equal(result.signals.pitchDown, true);
});

test("posture evaluator includes baseline deltas for diagnostics", () => {
  const result = evaluatePosture(baseline, makeSample(0.091, 0.421));

  assert.equal(result.classification, "forward");
  assert.ok(result.metrics.earForwardDelta > postureThresholds.earForwardDelta);
  assert.ok(result.metrics.noseForwardDelta > postureThresholds.noseForwardDelta);
  assert.equal(result.metrics.shoulderWidth, 2);
});
