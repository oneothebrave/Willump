import test from "node:test";
import assert from "node:assert/strict";
import { acceptPoseForRun, summarizePoseBaseline } from "./camera-pose-capture.mjs";

const landmarkNames = ["nose", "leftEar", "rightEar", "leftShoulder", "rightShoulder"];

function makePose(value, poseDetected = true) {
  return {
    poseDetected,
    landmarks: Object.fromEntries(
      landmarkNames.map((name) => [
        name,
        {
          image: { x: value, y: value, z: value, visibility: 0.99, presence: 0.98 },
          world: { x: value, y: value, z: value, visibility: 0.97, presence: 0.96 },
        },
      ]),
    ),
  };
}

test("posture baseline uses medians from at least eight usable poses", () => {
  const baseline = summarizePoseBaseline(Array.from({ length: 10 }, (_, index) => makePose(index)));

  assert.deepEqual(baseline.samples, { received: 10, usable: 10 });
  assert.equal(baseline.landmarks.nose.image.x, 4.5);
  assert.equal(baseline.landmarks.rightShoulder.world.z, 4.5);
  assert.equal(baseline.landmarks.leftEar.image.visibility, 0.99);
});

test("posture baseline rejects fewer than eight usable poses", () => {
  const poses = [
    ...Array.from({ length: 7 }, (_, index) => makePose(index)),
    ...Array.from({ length: 3 }, (_, index) => makePose(index, false)),
  ];

  assert.throws(
    () => summarizePoseBaseline(poses),
    /posture baseline requires 8 usable poses, got 7/,
  );
});

test("posture capture discards poses from an earlier camera run", () => {
  const state = { run: undefined, poses: [] };
  acceptPoseForRun(state, "11111111", makePose(100));
  for (let index = 0; index < 10; index++) {
    acceptPoseForRun(state, "22222222", makePose(index));
  }

  assert.equal(state.run, "22222222");
  assert.equal(state.poses.length, 10);
  assert.equal(summarizePoseBaseline(state.poses).landmarks.nose.image.x, 4.5);
});
