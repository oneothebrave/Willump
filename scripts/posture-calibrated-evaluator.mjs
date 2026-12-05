import { extractPostureCalibrationFeatures } from "./posture-calibration.mjs";

export function createCalibratedPostureEvaluator(calibration) {
  const rule = calibration?.report?.candidateRule;
  if (
    calibration?.schemaVersion !== 1 ||
    rule?.kind !== "nose-ear-offset-with-height-guard" ||
    rule.verdict !== "separable" ||
    !Number.isFinite(rule.noseEarXMax) ||
    !Number.isFinite(rule.noseYMax)
  ) {
    throw new Error("posture calibration does not contain a separable supported rule");
  }

  const thresholds = Object.freeze({
    noseEarXMax: rule.noseEarXMax,
    noseYMax: rule.noseYMax,
  });
  return (pose) => {
    const metrics = extractPostureCalibrationFeatures(pose);
    if (metrics === undefined) {
      return undefined;
    }
    const signals = {
      forwardOffset: metrics.noseEarX <= thresholds.noseEarXMax,
      belowNaturalHeadHeight: metrics.noseY <= thresholds.noseYMax,
    };
    return {
      classification: signals.forwardOffset
        ? signals.belowNaturalHeadHeight
          ? "forward"
          : "normal"
        : signals.belowNaturalHeadHeight
          ? "uncertain"
          : "normal",
      thresholds,
      signals,
      metrics,
    };
  };
}
