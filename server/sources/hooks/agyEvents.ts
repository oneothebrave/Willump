import { randomUUID } from "node:crypto";
import type { AgentEventType } from "../../../src/domain/agentStatus";
import { createAgentEventMessage, normalizeAgentEvent } from "../../../src/domain/statusProtocol";
import type { SendStatusMessage } from "../statusSource";

export const agyHookNames = [
  "SessionStart",
  "PreInvocation",
  "PreToolUse",
  "PostToolUse",
  "PostInvocation",
  "Stop",
] as const;

export const agyTerminationReasons = [
  "NO_TOOL_CALL",
  "MAX_INVOCATIONS",
  "MAX_FORCED_INVOCATIONS",
  "MAX_TOKEN_BUDGET_EXCEEDED",
  "ERROR",
  "USER_CANCELED",
  "TERMINAL_STEP_TYPE",
  "TERMINAL_CUSTOM_HOOK",
  "INJECTED_RESPONSE",
] as const;

const failureTerminationReasons = new Set<AgyTerminationReason>([
  "ERROR",
  "MAX_INVOCATIONS",
  "MAX_FORCED_INVOCATIONS",
  "MAX_TOKEN_BUDGET_EXCEEDED",
  "TERMINAL_CUSTOM_HOOK",
]);

const completionTerminationReasons = new Set<AgyTerminationReason>([
  "NO_TOOL_CALL",
  "INJECTED_RESPONSE",
]);

export type AgyHookName = (typeof agyHookNames)[number];
export type AgyTerminationReason = (typeof agyTerminationReasons)[number];

export type AgyHookEvent = {
  id: string;
  hook_event_name: AgyHookName;
  conversation_id: string;
  observed_at?: number;
  step_idx?: number;
  invocation_num?: number;
  execution_num?: number;
  tool_name?: string;
  tool_use_id?: string;
  may_require_approval?: boolean;
  termination_reason?: AgyTerminationReason;
  has_error?: boolean;
  fully_idle?: boolean;
  continuation_active?: boolean;
};

function isShortString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isAgyHookEvent(value: unknown): value is AgyHookEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const fields = value as Record<string, unknown>;
  if (
    !isShortString(fields.id) ||
    !isShortString(fields.conversation_id) ||
    !agyHookNames.includes(fields.hook_event_name as AgyHookName)
  ) {
    return false;
  }

  for (const key of ["observed_at", "step_idx", "invocation_num", "execution_num"]) {
    if (fields[key] !== undefined && !isNonNegativeInt(fields[key])) {
      return false;
    }
  }

  for (const key of ["may_require_approval", "has_error", "fully_idle", "continuation_active"]) {
    if (fields[key] !== undefined && typeof fields[key] !== "boolean") {
      return false;
    }
  }

  for (const key of ["tool_name", "tool_use_id"]) {
    if (fields[key] !== undefined && !isShortString(fields[key])) {
      return false;
    }
  }

  if (
    fields.termination_reason !== undefined &&
    !agyTerminationReasons.includes(fields.termination_reason as AgyTerminationReason)
  ) {
    return false;
  }

  const hookName = fields.hook_event_name as AgyHookName;
  if (hookName === "PreToolUse" || hookName === "PostToolUse") {
    if (!isShortString(fields.tool_name) || !isShortString(fields.tool_use_id)) {
      return false;
    }
  }

  return true;
}

function mapToolEventType(toolName: string): AgentEventType {
  if (toolName === "run_command") {
    return "command.started";
  }
  if (toolName === "edit_file" || toolName === "write_file") {
    return "file.change";
  }
  if (toolName === "search_web") {
    return "search.started";
  }
  return "tool.started";
}

export function createAgyHookEventPublisher(send: SendStatusMessage, pinnedSession?: string) {
  let session = pinnedSession;
  let activeTurn = false;
  let backgroundWorkPending = false;
  let turnSequence = 0;
  let currentTurnId: string | undefined;
  const seen = new Set<string>();
  const tools = new Map<string, AgentEventType>();
  const waitingTools = new Set<string>();
  let lastHook: AgyHookName | undefined;
  let accepted = 0;
  let ignored = 0;

  function remember(id: string) {
    seen.add(id);
    if (seen.size > 512) {
      seen.delete(seen.values().next().value!);
    }
  }

  function emit(type: AgentEventType, detail: string, id: string = randomUUID()) {
    send(createAgentEventMessage(normalizeAgentEvent({ id, type, origin: "agy", detail })));
  }

  function clearActiveWork() {
    tools.clear();
    waitingTools.clear();
  }

  function currentActivity(): AgentEventType {
    if (waitingTools.size > 0) {
      return "approval.requested";
    }
    const activeTools = [...tools.values()];
    const lastTool = activeTools[activeTools.length - 1];
    if (lastTool) {
      return lastTool;
    }
    return "reasoning.started";
  }

  function beginTurn() {
    clearActiveWork();
    activeTurn = true;
    backgroundWorkPending = false;
    turnSequence++;
    currentTurnId = `turn-${turnSequence}`;
  }

  return {
    status: () => ({
      sessionId: session ?? null,
      turnId: currentTurnId ?? null,
      lastHook,
      accepted,
      ignored,
      activeTools: tools.size,
      waitingForUser: activeTurn && waitingTools.size > 0,
      backgroundWorkPending,
    }),
    reset(
      expectedSession: string | null,
      expectedTurn: string | null,
      detail = "AGY session binding manually reset",
    ) {
      if ((session ?? null) !== expectedSession || (currentTurnId ?? null) !== expectedTurn) {
        return false;
      }
      clearActiveWork();
      activeTurn = false;
      backgroundWorkPending = false;
      currentTurnId = undefined;
      session = pinnedSession;
      lastHook = undefined;
      emit("thread.idle", detail);
      return true;
    },
    receive(event: AgyHookEvent) {
      const ignore = () => {
        ignored++;
        return false;
      };

      if (seen.has(event.id)) {
        return ignore();
      }
      remember(event.id);

      if (event.hook_event_name === "SessionStart") {
        // SessionStart is informational and does not steal ownership or override active work.
        if (session && session !== event.conversation_id) {
          return ignore();
        }
        accepted++;
        lastHook = event.hook_event_name;
        return true;
      }

      if (!session) {
        if (event.hook_event_name !== "PreInvocation" && event.hook_event_name !== "PreToolUse") {
          return ignore();
        }
        session = event.conversation_id;
      } else if (session !== event.conversation_id) {
        // Only allow a fresh conversation to take over after the previous turn stopped.
        if (!pinnedSession && !activeTurn && event.hook_event_name === "PreInvocation") {
          session = event.conversation_id;
        } else {
          return ignore();
        }
      }

      switch (event.hook_event_name) {
        case "PreInvocation": {
          accepted++;
          lastHook = event.hook_event_name;
          if (!activeTurn) {
            beginTurn();
            emit("turn.started", "AGY invocation started", event.id);
          } else {
            backgroundWorkPending = false;
            emit(currentActivity(), "AGY hook: PreInvocation", event.id);
          }
          break;
        }
        case "PreToolUse": {
          accepted++;
          lastHook = event.hook_event_name;
          if (!activeTurn) {
            beginTurn();
          }
          backgroundWorkPending = false;
          const toolType = mapToolEventType(event.tool_name!);
          tools.set(event.tool_use_id!, toolType);
          if (event.tool_name === "ask_question" || event.may_require_approval === true) {
            waitingTools.add(event.tool_use_id!);
          }
          emit(currentActivity(), `AGY hook: PreToolUse (${event.tool_name})`, event.id);
          break;
        }
        case "PostToolUse": {
          if (!activeTurn) {
            return ignore();
          }
          accepted++;
          lastHook = event.hook_event_name;
          tools.delete(event.tool_use_id!);
          waitingTools.delete(event.tool_use_id!);
          emit(currentActivity(), `AGY hook: PostToolUse (${event.tool_name})`, event.id);
          break;
        }
        case "PostInvocation": {
          if (!activeTurn) {
            return ignore();
          }
          accepted++;
          lastHook = event.hook_event_name;
          emit(currentActivity(), "AGY hook: PostInvocation", event.id);
          break;
        }
        case "Stop": {
          if (!activeTurn) {
            return ignore();
          }
          accepted++;
          lastHook = event.hook_event_name;
          clearActiveWork();

          const reason = event.termination_reason;
          if (event.has_error === true || (reason && failureTerminationReasons.has(reason))) {
            activeTurn = false;
            backgroundWorkPending = false;
            currentTurnId = undefined;
            emit("turn.failed", `AGY stop: ${reason ?? "ERROR"}`, event.id);
          } else if (reason === "USER_CANCELED") {
            activeTurn = false;
            backgroundWorkPending = false;
            currentTurnId = undefined;
            emit("thread.idle", "AGY turn canceled by user", event.id);
          } else if (reason && completionTerminationReasons.has(reason)) {
            if (event.fully_idle === false) {
              // Background tasks or async subagents are still running: retain ownership and
              // keep working state instead of emitting an early completion chime.
              backgroundWorkPending = true;
              emit("tool.started", "AGY waiting on background tasks", event.id);
            } else {
              activeTurn = false;
              backgroundWorkPending = false;
              currentTurnId = undefined;
              emit("turn.completed", `AGY stop: ${reason}`, event.id);
            }
          } else {
            activeTurn = false;
            backgroundWorkPending = false;
            currentTurnId = undefined;
            emit("thread.idle", `AGY stop: ${reason ?? "UNKNOWN"}`, event.id);
          }
          break;
        }
      }

      if (process.env.AGENT_INDICATOR_DEBUG_EVENTS === "1") {
        console.log(
          `[agy-hooks] ${event.hook_event_name} conversation=${event.conversation_id} turn=${currentTurnId ?? "-"}`,
        );
      }
      return true;
    },
  };
}
