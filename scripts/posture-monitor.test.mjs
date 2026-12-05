import test from "node:test";
import assert from "node:assert/strict";
import { createPostureFrameProcessor, requestPostureReminder } from "./posture-monitor.mjs";

function makePose(earX, noseY, confidence = 1, noseEarX = 0.1) {
  const shoulderWidth = 0.4;
  const shoulderX = 0.6;
  const shoulderY = 0.6;
  const landmark = (x, y, z = 0) => ({
    image: { x, y, z, visibility: confidence, presence: confidence },
  });
  const earCenterX = shoulderX + earX * shoulderWidth;
  return {
    poseDetected: true,
    landmarks: {
      nose: landmark(
        earCenterX + noseEarX * shoulderWidth,
        shoulderY - noseY * shoulderWidth,
        -0.3,
      ),
      leftEye: landmark(earCenterX - 0.02, 0.25, -0.2),
      rightEye: landmark(earCenterX + 0.06, 0.25, -0.2),
      leftEar: landmark(earCenterX - 0.08, 0.3, -0.1),
      rightEar: landmark(earCenterX + 0.08, 0.3, -0.1),
      leftShoulder: landmark(0.4, shoulderY),
      rightShoulder: landmark(0.8, shoulderY),
    },
  };
}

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

test("posture monitor connects evaluation to debounced state", async () => {
  const logs = [];
  let reminders = 0;
  const processFrame = createPostureFrameProcessor({
    calibration,
    detectPose: async () => makePose(0.3, 0.7),
    remind: async () => {
      reminders++;
      return true;
    },
    log: (message) => logs.push(message),
  });

  assert.equal(
    (await processFrame(Buffer.alloc(0), { run: "11111111", sequence: 1 })).status.state,
    "normal",
  );
  assert.equal(
    (await processFrame(Buffer.alloc(0), { run: "11111111", sequence: 2 })).status.state,
    "normal",
  );
  const result = await processFrame(Buffer.alloc(0), { run: "11111111", sequence: 3 });

  assert.equal(result.classification, "forward");
  assert.equal(result.status.state, "forward");
  assert.equal(result.status.shouldRemind, true);
  assert.equal(result.reminderDelivered, true);
  assert.equal(reminders, 1);
  assert.match(logs[2], /classification=forward state=forward remind=1 changed=1/);
  assert.match(logs[2], /delivered=1/);
  assert.match(logs[2], /earX=0\.300 noseX=0\.400 noseY=0\.700 noseEarX=0\.100/);

  const repeated = await processFrame(Buffer.alloc(0), { run: "11111111", sequence: 4 });
  assert.equal(repeated.status.state, "forward");
  assert.equal(repeated.reminderDelivered, undefined);
  assert.equal(reminders, 1);
});

test("posture reminder request sends only the fixed local action", async () => {
  let request;
  const delivered = await requestPostureReminder({
    port: 9876,
    fetchRequest: async (url, options) => {
      request = { url, options };
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
    },
  });

  assert.equal(delivered, true);
  assert.deepEqual(request, {
    url: "http://127.0.0.1:9876/control/posture-reminder",
    options: {
      method: "POST",
      headers: { "x-willump-control": "posture-reminder" },
      signal: request.options.signal,
    },
  });
  assert.equal(request.options.signal instanceof AbortSignal, true);
});

test("posture monitor treats low confidence and missing poses as uncertain", async () => {
  const poses = [makePose(0.3, 0.9, 0.7), { poseDetected: false, landmarks: {} }];
  const processFrame = createPostureFrameProcessor({
    calibration,
    detectPose: async () => poses.shift(),
    log: () => {},
  });

  const lowConfidence = await processFrame(Buffer.alloc(0), { run: "11111111", sequence: 1 });
  const missing = await processFrame(Buffer.alloc(0), { run: "11111111", sequence: 2 });

  assert.equal(lowConfidence.classification, "uncertain");
  assert.equal(lowConfidence.reason, "low-confidence");
  assert.equal(missing.classification, "uncertain");
  assert.equal(missing.reason, "no-pose");
});

test("posture monitor resets debouncing when the camera run changes", async () => {
  const processFrame = createPostureFrameProcessor({
    calibration,
    detectPose: async () => makePose(0.3, 0.7),
    log: () => {},
  });
  await processFrame(Buffer.alloc(0), { run: "11111111", sequence: 1 });
  await processFrame(Buffer.alloc(0), { run: "11111111", sequence: 2 });
  assert.equal(
    (await processFrame(Buffer.alloc(0), { run: "11111111", sequence: 3 })).status.state,
    "forward",
  );

  const restarted = await processFrame(Buffer.alloc(0), { run: "22222222", sequence: 1 });
  assert.equal(restarted.status.state, "normal");
  assert.equal(restarted.status.forwardFrames, 1);
});
