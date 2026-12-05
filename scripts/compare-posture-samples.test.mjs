import test from "node:test";
import assert from "node:assert/strict";
import { comparePostureSamples } from "./compare-posture-samples.mjs";

function makeSample(headZ) {
  const world = (x, y, z) => ({ x, y, z, visibility: 1, presence: 1 });
  return {
    landmarks: {
      nose: { world: world(0, -2, headZ + 0.5) },
      leftEar: { world: world(-0.25, -1.5, headZ) },
      rightEar: { world: world(0.25, -1.5, headZ) },
      leftShoulder: { world: world(-1, 0, 0) },
      rightShoulder: { world: world(1, 0, 0) },
    },
  };
}

test("posture comparison normalizes forward head displacement by shoulder width", () => {
  const comparison = comparePostureSamples(makeSample(0.5), makeSample(1.1));

  assert.deepEqual(comparison.forwardAxis, { x: 0, z: 1 });
  assert.equal(comparison.delta.earForward, 0.30000000000000004);
  assert.equal(comparison.delta.noseForward, 0.30000000000000004);
  assert.equal(comparison.delta.earHeight, 0);
  assert.equal(comparison.delta.earLateral, 0);
});
