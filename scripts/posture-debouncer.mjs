const classifications = new Set(["normal", "forward", "uncertain"]);

export function createPostureDebouncer({ enterFrames = 3, exitFrames = 3 } = {}) {
  if (!Number.isInteger(enterFrames) || enterFrames < 1) {
    throw new Error(`enterFrames must be a positive integer, got: ${enterFrames}`);
  }
  if (!Number.isInteger(exitFrames) || exitFrames < 1) {
    throw new Error(`exitFrames must be a positive integer, got: ${exitFrames}`);
  }

  let state = "normal";
  let forwardFrames = 0;
  let clearFrames = 0;

  return {
    update(classification) {
      if (!classifications.has(classification)) {
        throw new Error(`unknown posture classification: ${classification}`);
      }

      let changed = false;
      if (state === "normal") {
        clearFrames = 0;
        forwardFrames = classification === "forward" ? forwardFrames + 1 : 0;
        if (forwardFrames >= enterFrames) {
          state = "forward";
          forwardFrames = 0;
          changed = true;
        }
      } else {
        forwardFrames = 0;
        clearFrames = classification === "forward" ? 0 : clearFrames + 1;
        if (clearFrames >= exitFrames) {
          state = "normal";
          clearFrames = 0;
          changed = true;
        }
      }

      return {
        state,
        shouldRemind: state === "forward",
        changed,
        forwardFrames,
        clearFrames,
      };
    },
    reset() {
      const changed = state !== "normal";
      state = "normal";
      forwardFrames = 0;
      clearFrames = 0;
      return {
        state,
        shouldRemind: false,
        changed,
        forwardFrames,
        clearFrames,
      };
    },
  };
}
