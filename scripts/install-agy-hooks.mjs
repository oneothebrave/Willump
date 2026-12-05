import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AGY_TOOL_MATCHER } from "./agy-hook-payload.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const AGY_HOOK_NAME = "willump-indicator";

function formatCommand(executable, sender) {
  return `"${executable}" "${sender}"`;
}

function buildWillumpHookSpec(command) {
  const handler = { type: "command", command, timeout: 2 };
  const preToolHandler = {
    type: "command",
    command: `${command} --event=PreToolUse`,
    timeout: 2,
  };
  return {
    enabled: true,
    SessionStart: [{ ...handler }],
    PreInvocation: [{ ...handler }],
    PreToolUse: [{ matcher: AGY_TOOL_MATCHER, hooks: [{ ...preToolHandler }] }],
    PostToolUse: [{ matcher: AGY_TOOL_MATCHER, hooks: [{ ...handler }] }],
    PostInvocation: [{ ...handler }],
    Stop: [{ ...handler }],
  };
}

export function updateAgyHookConfig(config, { command, uninstall = false }) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("Invalid existing agy hooks config");
  }
  const updated = structuredClone(config);
  if (uninstall) {
    delete updated[AGY_HOOK_NAME];
    return updated;
  }
  updated[AGY_HOOK_NAME] = buildWillumpHookSpec(command);
  return updated;
}

export async function installAgyHooks({
  target,
  uninstall = false,
  executable = process.execPath,
  sender = join(root, "scripts", "agy-hook.mjs"),
}) {
  const command = formatCommand(executable, sender);
  let config = {};
  let original;
  try {
    original = await readFile(target, "utf8");
    config = JSON.parse(original);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
  const encoded =
    JSON.stringify(updateAgyHookConfig(config, { command, uninstall }), null, 2) + "\n";
  if (original === encoded) {
    return false;
  }
  await mkdir(dirname(target), { recursive: true });
  if (original) {
    await copyFile(target, `${target}.${Date.now()}.bak`);
  }
  await writeFile(target, encoded);
  return true;
}

export function resolveAgyHooksTarget(globalScope = false, env = process.env) {
  if (globalScope) {
    const configDir = env.ANTIGRAVITY_CONFIG_DIR || join(homedir(), ".gemini", "config");
    return join(configDir, "hooks.json");
  }
  return join(root, ".agents", "hooks.json");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((argument) => !["--global", "--uninstall"].includes(argument))) {
    throw new Error("Usage: npm run hooks:install -- [--global] [--uninstall]");
  }
  const uninstall = args.includes("--uninstall");
  const globalScope = args.includes("--global");
  const target = resolveAgyHooksTarget(globalScope);
  const changed = await installAgyHooks({ target, uninstall });
  let action = "Unchanged";
  if (changed) {
    action = uninstall ? "Removed" : "Installed";
  }
  console.log(`${action} agy notification hooks: ${target}`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
