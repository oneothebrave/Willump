import assert from "node:assert/strict";
import { test } from "node:test";
import type { StatusMessage } from "../../../src/domain/statusProtocol";
import { createAgyHookEventPublisher, isAgyHookEvent, type AgyHookEvent } from "./agyEvents";

function createHarness(pinnedSession?: string) {
  const events: Array<{ id: string; type: string; origin: string }> = [];
  const publisher = createAgyHookEventPublisher((message: StatusMessage) => {
    if (message.kind === "agent.event") {
      events.push({
        id: message.event.id,
        type: message.event.type,
        origin: message.event.origin,
      });
    }
  }, pinnedSession);
  return { publisher, events };
}

function hook(
  overrides: Partial<AgyHookEvent> & Pick<AgyHookEvent, "id" | "hook_event_name">,
): AgyHookEvent {
  return {
    conversation_id: "conv-1",
    ...overrides,
  };
}

test("isAgyHookEvent validates required and optional fields strictly", () => {
  assert.equal(
    isAgyHookEvent({ id: "1", hook_event_name: "PreInvocation", conversation_id: "conv-1" }),
    true,
  );
  assert.equal(
    isAgyHookEvent({
      id: "2",
      hook_event_name: "PreToolUse",
      conversation_id: "conv-1",
      tool_name: "run_command",
      tool_use_id: "tool-1",
      may_require_approval: true,
    }),
    true,
  );
  assert.equal(
    isAgyHookEvent({
      id: "3",
      hook_event_name: "PreToolUse",
      conversation_id: "conv-1",
      tool_name: "run_command",
    }),
    false,
  );
  assert.equal(
    isAgyHookEvent({
      id: "4",
      hook_event_name: "UnknownEvent",
      conversation_id: "conv-1",
    }),
    false,
  );
  assert.equal(
    isAgyHookEvent({
      id: "5",
      hook_event_name: "Stop",
      conversation_id: "conv-1",
      termination_reason: "BAD_REASON",
    }),
    false,
  );
  assert.equal(
    isAgyHookEvent({
      id: "6",
      hook_event_name: "PreInvocation",
      conversation_id: "conv-1",
      step_idx: -1,
    }),
    false,
  );
});

test("maps invocation, parallel tools, ask_question, elevated commands, and completion", () => {
  const { publisher, events } = createHarness();

  // SessionStart does not steal binding or emit an event.
  assert.equal(publisher.receive(hook({ id: "s0", hook_event_name: "SessionStart" })), true);
  assert.equal(events.length, 0);
  assert.equal(publisher.status().sessionId, null);

  assert.equal(publisher.receive(hook({ id: "e1", hook_event_name: "PreInvocation" })), true);
  assert.equal(
    publisher.receive(
      hook({
        id: "e2",
        hook_event_name: "PreToolUse",
        tool_name: "run_command",
        tool_use_id: "cmd-1",
      }),
    ),
    true,
  );
  assert.equal(
    publisher.receive(
      hook({
        id: "e3",
        hook_event_name: "PreToolUse",
        tool_name: "edit_file",
        tool_use_id: "edit-1",
      }),
    ),
    true,
  );
  assert.equal(
    publisher.receive(
      hook({
        id: "e4",
        hook_event_name: "PreToolUse",
        tool_name: "ask_question",
        tool_use_id: "ask-1",
      }),
    ),
    true,
  );
  assert.equal(publisher.status().waitingForUser, true);
  assert.equal(
    publisher.receive(
      hook({
        id: "e5",
        hook_event_name: "PostToolUse",
        tool_name: "ask_question",
        tool_use_id: "ask-1",
      }),
    ),
    true,
  );
  assert.equal(publisher.status().waitingForUser, false);
  assert.equal(
    publisher.receive(
      hook({
        id: "e6",
        hook_event_name: "PostToolUse",
        tool_name: "edit_file",
        tool_use_id: "edit-1",
      }),
    ),
    true,
  );
  assert.equal(
    publisher.receive(
      hook({
        id: "e7",
        hook_event_name: "PostToolUse",
        tool_name: "run_command",
        tool_use_id: "cmd-1",
      }),
    ),
    true,
  );
  assert.equal(
    publisher.receive(
      hook({
        id: "e8",
        hook_event_name: "PreToolUse",
        tool_name: "run_command",
        tool_use_id: "cmd-elevated",
        may_require_approval: true,
      }),
    ),
    true,
  );
  assert.equal(
    publisher.receive(
      hook({
        id: "e9",
        hook_event_name: "PostToolUse",
        tool_name: "run_command",
        tool_use_id: "cmd-elevated",
      }),
    ),
    true,
  );
  assert.equal(
    publisher.receive(
      hook({
        id: "e10",
        hook_event_name: "Stop",
        termination_reason: "NO_TOOL_CALL",
      }),
    ),
    true,
  );

  assert.deepEqual(
    events.map((event) => event.type),
    [
      "turn.started",
      "command.started",
      "file.change",
      "approval.requested",
      "file.change",
      "command.started",
      "reasoning.started",
      "approval.requested",
      "reasoning.started",
      "turn.completed",
    ],
  );
  assert.ok(events.every((event) => event.origin === "agy"));
});

test("isolates subagent conversations during active turn and allows takeover after Stop", () => {
  const { publisher, events } = createHarness();

  assert.equal(publisher.receive(hook({ id: "p1", hook_event_name: "PreInvocation" })), true);
  // Subagent conversation must not take over or complete the parent turn.
  assert.equal(
    publisher.receive(
      hook({ id: "sub1", hook_event_name: "PreInvocation", conversation_id: "subagent-1" }),
    ),
    false,
  );
  assert.equal(
    publisher.receive(
      hook({
        id: "sub2",
        hook_event_name: "Stop",
        conversation_id: "subagent-1",
        termination_reason: "NO_TOOL_CALL",
      }),
    ),
    false,
  );
  assert.equal(publisher.status().sessionId, "conv-1");

  // Parent turn stops normally.
  assert.equal(
    publisher.receive(
      hook({ id: "p2", hook_event_name: "Stop", termination_reason: "NO_TOOL_CALL" }),
    ),
    true,
  );
  // Duplicate Stop or delayed PostToolUse after Stop is ignored.
  assert.equal(
    publisher.receive(
      hook({ id: "p3", hook_event_name: "Stop", termination_reason: "NO_TOOL_CALL" }),
    ),
    false,
  );
  assert.equal(
    publisher.receive(
      hook({
        id: "p4",
        hook_event_name: "PostToolUse",
        tool_name: "run_command",
        tool_use_id: "late",
      }),
    ),
    false,
  );

  // A new conversation can now take over on PreInvocation.
  assert.equal(
    publisher.receive(
      hook({ id: "n1", hook_event_name: "PreInvocation", conversation_id: "conv-2" }),
    ),
    true,
  );
  assert.equal(publisher.status().sessionId, "conv-2");
  assert.deepEqual(
    events.map((event) => event.type),
    ["turn.started", "turn.completed", "turn.started"],
  );
});

test("Stop with fully_idle=false keeps parent ownership during async subagents and avoids early completion", () => {
  const { publisher, events } = createHarness();

  assert.equal(publisher.receive(hook({ id: "m1", hook_event_name: "PreInvocation" })), true);
  assert.equal(
    publisher.receive(
      hook({
        id: "m2",
        hook_event_name: "PreToolUse",
        tool_name: "invoke_subagent",
        tool_use_id: "sub-call-1",
      }),
    ),
    true,
  );
  assert.equal(
    publisher.receive(
      hook({
        id: "m3",
        hook_event_name: "PostToolUse",
        tool_name: "invoke_subagent",
        tool_use_id: "sub-call-1",
      }),
    ),
    true,
  );
  // Parent pauses turn while async subagent is still running.
  assert.equal(
    publisher.receive(
      hook({
        id: "m4",
        hook_event_name: "Stop",
        termination_reason: "NO_TOOL_CALL",
        fully_idle: false,
      }),
    ),
    true,
  );
  assert.equal(publisher.status().sessionId, "conv-1");
  assert.equal(publisher.status().backgroundWorkPending, true);

  // Async subagent activity and completion must NOT hijack the parent session or chime early.
  assert.equal(
    publisher.receive(
      hook({ id: "sa1", hook_event_name: "PreInvocation", conversation_id: "subagent-1" }),
    ),
    false,
  );
  assert.equal(
    publisher.receive(
      hook({
        id: "sa2",
        hook_event_name: "Stop",
        conversation_id: "subagent-1",
        termination_reason: "NO_TOOL_CALL",
        fully_idle: true,
      }),
    ),
    false,
  );
  assert.equal(publisher.status().sessionId, "conv-1");

  // Parent wakes up to process subagent result, asks user, and finally completes.
  assert.equal(publisher.receive(hook({ id: "m5", hook_event_name: "PreInvocation" })), true);
  assert.equal(publisher.status().backgroundWorkPending, false);
  assert.equal(
    publisher.receive(
      hook({
        id: "m6",
        hook_event_name: "PreToolUse",
        tool_name: "ask_question",
        tool_use_id: "ask-final",
      }),
    ),
    true,
  );
  assert.equal(
    publisher.receive(
      hook({
        id: "m7",
        hook_event_name: "PostToolUse",
        tool_name: "ask_question",
        tool_use_id: "ask-final",
      }),
    ),
    true,
  );
  assert.equal(
    publisher.receive(
      hook({
        id: "m8",
        hook_event_name: "Stop",
        termination_reason: "NO_TOOL_CALL",
        fully_idle: true,
      }),
    ),
    true,
  );

  assert.equal(publisher.status().backgroundWorkPending, false);
  assert.deepEqual(
    events.map((event) => event.type),
    [
      "turn.started",
      "tool.started",
      "reasoning.started",
      "tool.started",
      "reasoning.started",
      "approval.requested",
      "reasoning.started",
      "turn.completed",
    ],
  );
  assert.equal(events.filter((event) => event.type === "turn.completed").length, 1);
});

test("maps Stop termination reasons and error flags accurately", () => {
  const { publisher, events } = createHarness();

  publisher.receive(hook({ id: "a1", hook_event_name: "PreInvocation" }));
  publisher.receive(
    hook({ id: "a2", hook_event_name: "Stop", termination_reason: "USER_CANCELED" }),
  );

  publisher.receive(hook({ id: "b1", hook_event_name: "PreInvocation" }));
  publisher.receive(hook({ id: "b2", hook_event_name: "Stop", termination_reason: "ERROR" }));

  publisher.receive(hook({ id: "c1", hook_event_name: "PreInvocation" }));
  publisher.receive(
    hook({
      id: "c2",
      hook_event_name: "Stop",
      termination_reason: "NO_TOOL_CALL",
      has_error: true,
    }),
  );

  publisher.receive(hook({ id: "d1", hook_event_name: "PreInvocation" }));
  publisher.receive(
    hook({ id: "d2", hook_event_name: "Stop", termination_reason: "TERMINAL_STEP_TYPE" }),
  );

  assert.deepEqual(
    events.map((event) => event.type),
    [
      "turn.started",
      "thread.idle",
      "turn.started",
      "turn.failed",
      "turn.started",
      "turn.failed",
      "turn.started",
      "thread.idle",
    ],
  );
});

test("respects pinned session, deduplicates ids, and enforces guarded session reset", () => {
  const { publisher, events } = createHarness("pinned-conv");

  assert.equal(
    publisher.receive(
      hook({ id: "x1", hook_event_name: "PreInvocation", conversation_id: "other" }),
    ),
    false,
  );
  assert.equal(
    publisher.receive(
      hook({ id: "x2", hook_event_name: "PreInvocation", conversation_id: "pinned-conv" }),
    ),
    true,
  );
  // Duplicate ID ignored.
  assert.equal(
    publisher.receive(
      hook({ id: "x2", hook_event_name: "PreInvocation", conversation_id: "pinned-conv" }),
    ),
    false,
  );

  const turnId = publisher.status().turnId;
  assert.ok(turnId);
  assert.equal(publisher.reset("wrong", turnId), false);
  assert.equal(publisher.reset("pinned-conv", "wrong-turn"), false);
  assert.equal(publisher.reset("pinned-conv", turnId), true);
  assert.equal(publisher.status().sessionId, "pinned-conv");
  assert.equal(publisher.status().turnId, null);
  assert.deepEqual(
    events.map((event) => event.type),
    ["turn.started", "thread.idle"],
  );
});
