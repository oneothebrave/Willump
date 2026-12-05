import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function detectPoseLandmarks(
  frame,
  {
    command = resolve(projectRoot, ".tmp/mediapipe-venv/bin/python"),
    args = [resolve(projectRoot, "scripts/pose_landmarks.py")],
  } = {},
) {
  return new Promise((resolvePose, rejectPose) => {
    const child = spawn(command, args, {
      cwd: projectRoot,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let inputError;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.stdin.once("error", (error) => {
      inputError = error;
    });
    child.once("error", rejectPose);
    child.once("close", (code) => {
      if (code !== 0) {
        rejectPose(new Error(`pose worker exited ${code}: ${stderr.trim()}`));
        return;
      }
      if (inputError !== undefined) {
        rejectPose(new Error(`pose worker input failed: ${inputError.message}`));
        return;
      }
      Promise.resolve(stdout).then(JSON.parse).then(resolvePose, rejectPose);
    });
    child.stdin.end(frame);
  });
}
