import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { comparePostureSamples } from "./compare-posture-samples.mjs";

export const postureThresholds = Object.freeze({
  earForwardDelta: 0.002,
  noseForwardDelta: 0.015,
  pitchDownDelta: -0.05,
});

export function evaluatePosture(baseline, sample) {
  const comparison = comparePostureSamples(baseline, sample);
  const metrics = {
    ...comparison.forward,
    earForwardDelta: comparison.delta.earForward,
    noseForwardDelta: comparison.delta.noseForward,
    pitchDelta: comparison.delta.noseHeight - comparison.delta.earHeight,
  };
  const signals = {
    earForward: metrics.earForwardDelta >= postureThresholds.earForwardDelta,
    noseForward: metrics.noseForwardDelta >= postureThresholds.noseForwardDelta,
    pitchDown: metrics.pitchDelta <= postureThresholds.pitchDownDelta,
  };
  return {
    classification: signals.pitchDown
      ? "uncertain"
      : signals.earForward && signals.noseForward
        ? "forward"
        : signals.earForward || signals.noseForward
          ? "uncertain"
          : "normal",
    thresholds: postureThresholds,
    signals,
    metrics,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [baselineArgument, sampleArgument] = process.argv.slice(2);
  if (baselineArgument === undefined || sampleArgument === undefined) {
    throw new Error("Usage: node scripts/posture-evaluator.mjs <baseline.json> <sample.json>");
  }
  const [baseline, sample] = await Promise.all([
    readFile(resolve(baselineArgument), "utf8").then(JSON.parse),
    readFile(resolve(sampleArgument), "utf8").then(JSON.parse),
  ]);
  console.log(JSON.stringify(evaluatePosture(baseline, sample), null, 2));
}
