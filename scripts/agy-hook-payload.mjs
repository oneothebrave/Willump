import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const AGY_HOOK_EVENTS = [
  "SessionStart",
  "PreInvocation",
  "PreToolUse",
  "PostToolUse",
  "PostInvocation",
  "Stop",
];

export const AGY_SAFE_PRETOOL_TOOLS = [
  "run_command",
  "edit_file",
  "write_file",
  "read_file",
  "search_web",
  "ask_question",
  "invoke_subagent",
];

const PATH_SCOPED_TOOLS = new Set(["read_file", "edit_file", "write_file"]);
const WRITE_TOOLS = new Set(["edit_file", "write_file"]);
const PROTECTED_CONFIG_DIRS = new Set([".git", ".agents", ".agent", "_agents", "_agent", ".codex"]);
const PROTECTED_CONFIG_FILES = new Set(["hooks.json", "mcp_config.json"]);

export const AGY_TOOL_MATCHER = `^(${AGY_SAFE_PRETOOL_TOOLS.join("|")})$`;

export function agyHookOutput(event, isPreToolUse = false) {
  const preTool = isPreToolUse || event?.hook_event_name === "PreToolUse";
  if (!preTool) {
    return {};
  }
  if (
    !event ||
    event.may_require_approval === true ||
    !AGY_SAFE_PRETOOL_TOOLS.includes(event.tool_name)
  ) {
    return { decision: "ask" };
  }
  return { decision: "allow" };
}

export const AGY_TERMINATION_REASONS = [
  "NO_TOOL_CALL",
  "MAX_INVOCATIONS",
  "MAX_FORCED_INVOCATIONS",
  "MAX_TOKEN_BUDGET_EXCEEDED",
  "ERROR",
  "USER_CANCELED",
  "TERMINAL_STEP_TYPE",
  "TERMINAL_CUSTOM_HOOK",
  "INJECTED_RESPONSE",
];

function isShortString(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function isNonNegativeInt(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function pathEntryExists(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    // Only ENOENT means the path component truly does not exist; any other error fails closed.
    return error?.code !== "ENOENT";
  }
}

// Resolve symlinks on the target or its deepest existing ancestor so new-file writes
// through a symlinked directory still resolve to the real destination. Dangling symlinks
// fail closed by returning null.
function resolveRealPath(targetPath) {
  let current = resolve(targetPath);
  const trailing = [];

  for (let depth = 0; depth < 64; depth++) {
    try {
      const real = realpathSync(current);
      return trailing.length ? join(real, ...trailing.reverse()) : real;
    } catch (error) {
      if (error?.code !== "ENOENT") {
        return null;
      }
      if (pathEntryExists(current)) {
        return null;
      }
      const parent = dirname(current);
      if (parent === current) {
        return null;
      }
      trailing.push(basename(current));
      current = parent;
    }
  }
  return null;
}

function isWithinRoot(realTarget, realRoot) {
  const diff = relative(realRoot, realTarget);
  if (diff === "") {
    return true;
  }
  return !diff.startsWith("..") && !isAbsolute(diff);
}

function isProtectedWriteTarget(realTarget, realRoots) {
  for (const realRoot of realRoots) {
    if (!isWithinRoot(realTarget, realRoot)) {
      continue;
    }
    const rel = relative(realRoot, realTarget);
    if (!rel) {
      continue;
    }
    const lowerSegments = rel
      .split(sep)
      .filter(Boolean)
      .map((segment) => segment.toLowerCase());
    if (lowerSegments.some((segment) => PROTECTED_CONFIG_DIRS.has(segment))) {
      return true;
    }
    const fileName = lowerSegments[lowerSegments.length - 1];
    if (fileName && PROTECTED_CONFIG_FILES.has(fileName)) {
      return true;
    }
  }
  return false;
}

function collectAllowedRoots(raw) {
  const rawRoots = [];
  if (Array.isArray(raw.workspacePaths)) {
    for (const entry of raw.workspacePaths) {
      if (typeof entry === "string" && entry.trim().length > 0) {
        rawRoots.push(entry);
      }
    }
  }
  if (
    typeof raw.artifactDirectoryPath === "string" &&
    raw.artifactDirectoryPath.trim().length > 0
  ) {
    rawRoots.push(raw.artifactDirectoryPath);
  }
  const realRoots = [];
  for (const rootPath of rawRoots) {
    const resolved = resolveRealPath(rootPath);
    if (resolved) {
      realRoots.push(resolved);
    }
  }
  return { rawRoots, realRoots };
}

function requiresPathApproval(raw, toolName, args) {
  if (!PATH_SCOPED_TOOLS.has(toolName)) {
    return false;
  }
  // Fail closed when target path or workspace boundaries are missing.
  const target = args?.Path;
  if (typeof target !== "string" || target.trim().length === 0) {
    return true;
  }
  const { rawRoots, realRoots } = collectAllowedRoots(raw);
  if (realRoots.length === 0) {
    return true;
  }
  const baseDir = typeof raw.cwd === "string" && raw.cwd.trim().length > 0 ? raw.cwd : rawRoots[0];
  const lexicalTarget = isAbsolute(target) ? resolve(target) : resolve(baseDir, target);
  const realTarget = resolveRealPath(lexicalTarget);
  if (!realTarget) {
    return true;
  }
  const withinAllowed = realRoots.some((realRoot) => isWithinRoot(realTarget, realRoot));
  if (!withinAllowed) {
    return true;
  }
  if (WRITE_TOOLS.has(toolName) && isProtectedWriteTarget(realTarget, realRoots)) {
    return true;
  }
  return false;
}

function requiresCommandApproval(toolName, args) {
  if (toolName !== "run_command") {
    return false;
  }
  if (!args || typeof args.CommandLine !== "string" || args.CommandLine.trim().length === 0) {
    return true;
  }
  return args.BypassSandbox === true;
}

// Only redacted metadata crosses loopback. Never forward prompts, args, errors, or paths.
export function agyHookPayload(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid agy hook input");
  }

  const event = { id: randomUUID(), observed_at: now };

  if (typeof raw.hookEventName === "string" && AGY_HOOK_EVENTS.includes(raw.hookEventName)) {
    event.hook_event_name = raw.hookEventName;
  }

  if (isShortString(raw.conversationId)) {
    event.conversation_id = raw.conversationId;
  }

  if (isNonNegativeInt(raw.stepIdx)) {
    event.step_idx = raw.stepIdx;
  }
  if (isNonNegativeInt(raw.invocationNum)) {
    event.invocation_num = raw.invocationNum;
  }
  if (isNonNegativeInt(raw.executionNum)) {
    event.execution_num = raw.executionNum;
  }

  const toolCall =
    raw.toolCall && typeof raw.toolCall === "object" && !Array.isArray(raw.toolCall)
      ? raw.toolCall
      : undefined;
  if (toolCall) {
    if (isShortString(toolCall.name)) {
      event.tool_name = toolCall.name;
    }
    if (isShortString(toolCall.id)) {
      event.tool_use_id = toolCall.id;
    }
  }

  if (event.hook_event_name === "PreToolUse" && toolCall && event.tool_name) {
    const args =
      toolCall.args && typeof toolCall.args === "object" && !Array.isArray(toolCall.args)
        ? toolCall.args
        : undefined;
    if (
      requiresCommandApproval(event.tool_name, args) ||
      requiresPathApproval(raw, event.tool_name, args)
    ) {
      event.may_require_approval = true;
    }
  }

  if (
    typeof raw.terminationReason === "string" &&
    AGY_TERMINATION_REASONS.includes(raw.terminationReason)
  ) {
    event.termination_reason = raw.terminationReason;
  }

  if (typeof raw.error === "string" && raw.error.length > 0) {
    event.has_error = true;
  }

  if (typeof raw.fullyIdle === "boolean") {
    event.fully_idle = raw.fullyIdle;
  }

  if (typeof raw.continuationActive === "boolean") {
    event.continuation_active = raw.continuationActive;
  }

  return event;
}
