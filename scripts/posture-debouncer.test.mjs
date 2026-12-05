import test from "node:test";
import assert from "node:assert/strict";
import { createPostureDebouncer } from "./posture-debouncer.mjs";

test("posture debouncer enters after consecutive forward frames", () => {
  const debouncer = createPostureDebouncer();

  assert.deepEqual(debouncer.update("forward"), {
    state: "normal",
    shouldRemind: false,
    changed: false,
    forwardFrames: 1,
    clearFrames: 0,
  });
  assert.equal(debouncer.update("forward").state, "normal");
  assert.deepEqual(debouncer.update("forward"), {
    state: "forward",
    shouldRemind: true,
    changed: true,
    forwardFrames: 0,
    clearFrames: 0,
  });
  assert.deepEqual(debouncer.update("forward"), {
    state: "forward",
    shouldRemind: true,
    changed: false,
    forwardFrames: 0,
    clearFrames: 0,
  });
});

test("normal and uncertain frames interrupt forward entry", () => {
  const debouncer = createPostureDebouncer();

  debouncer.update("forward");
  assert.equal(debouncer.update("uncertain").forwardFrames, 0);
  debouncer.update("forward");
  assert.equal(debouncer.update("normal").forwardFrames, 0);
  assert.equal(debouncer.update("forward").state, "normal");
  assert.equal(debouncer.update("forward").state, "normal");
  assert.equal(debouncer.update("forward").state, "forward");
});

test("posture debouncer exits after consecutive non-forward frames", () => {
  const debouncer = createPostureDebouncer();
  debouncer.update("forward");
  debouncer.update("forward");
  debouncer.update("forward");

  assert.equal(debouncer.update("normal").clearFrames, 1);
  assert.equal(debouncer.update("forward").clearFrames, 0);
  assert.equal(debouncer.update("uncertain").state, "forward");
  assert.equal(debouncer.update("normal").state, "forward");
  assert.deepEqual(debouncer.update("uncertain"), {
    state: "normal",
    shouldRemind: false,
    changed: true,
    forwardFrames: 0,
    clearFrames: 0,
  });
});

test("posture debouncer resets an active reminder", () => {
  const debouncer = createPostureDebouncer({ enterFrames: 1, exitFrames: 1 });
  debouncer.update("forward");

  assert.deepEqual(debouncer.reset(), {
    state: "normal",
    shouldRemind: false,
    changed: true,
    forwardFrames: 0,
    clearFrames: 0,
  });
  assert.equal(debouncer.reset().changed, false);
});

test("posture debouncer rejects invalid configuration and classifications", () => {
  assert.throws(() => createPostureDebouncer({ enterFrames: 0 }), /enterFrames/);
  assert.throws(() => createPostureDebouncer({ exitFrames: 1.5 }), /exitFrames/);
  assert.throws(() => createPostureDebouncer().update("missing"), /unknown posture classification/);
});
