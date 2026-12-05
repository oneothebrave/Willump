import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AGY_TOOL_MATCHER, agyHookOutput, agyHookPayload } from "./agy-hook-payload.mjs";

const senderPath = fileURLToPath(new URL("./agy-hook.mjs", import.meta.url));

function runSender(stdinText, port, extraArgs = []) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [senderPath, ...extraArgs], {
      env: { ...process.env, AGENT_INDICATOR_HOOK_PORT: String(port) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(stdinText);
  });
}

test("AGY_TOOL_MATCHER is anchored and rejects substring matches like MCP tools", () => {
  const regex = new RegExp(AGY_TOOL_MATCHER);
  assert.equal(regex.test("read_file"), true);
  assert.equal(regex.test("run_command"), true);
  assert.equal(regex.test("ask_question"), true);
  assert.equal(regex.test("mcp_fs_read_file"), false);
  assert.equal(regex.test("read_file_extra"), false);
});

test("agyHookPayload strips private fields and keeps only redacted metadata", () => {
  const payload = agyHookPayload(
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-123",
      stepIdx: 7,
      workspacePaths: ["/work/repo"],
      cwd: "/work/repo",
      transcriptPath: "/secret/transcript.jsonl",
      artifactDirectoryPath: "/secret/artifacts",
      modelName: "pro",
      lastUserInput: "secret user prompt with token ghp_123",
      error: "secret stderr output",
      toolCall: {
        id: "toolu_01",
        name: "run_command",
        args: {
          CommandLine: "echo super-secret-password",
          BypassSandbox: false,
        },
      },
    },
    1700000000000,
  );

  assert.equal(payload.observed_at, 1700000000000);
  assert.equal(payload.hook_event_name, "PreToolUse");
  assert.equal(payload.conversation_id, "conv-123");
  assert.equal(payload.step_idx, 7);
  assert.equal(payload.tool_name, "run_command");
  assert.equal(payload.tool_use_id, "toolu_01");
  assert.equal(payload.may_require_approval, undefined);
  assert.equal(payload.has_error, true);

  const serialized = JSON.stringify(payload);
  assert.doesNotMatch(serialized, /secret/);
  assert.doesNotMatch(serialized, /password/);
  assert.doesNotMatch(serialized, /transcript/);
  assert.doesNotMatch(serialized, /workspacePaths/);
  assert.doesNotMatch(serialized, /lastUserInput/);
});

test("agyHookPayload fails closed for out-of-workspace reads, missing roots, symlinks, and protected metadata", async () => {
  const base = await mkdtemp(join(tmpdir(), "willump-agy-paths-"));
  const workspace = join(base, "repo");
  const sibling = join(base, "repo2");
  const artifacts = join(base, "artifacts");
  const external = join(base, "external");

  try {
    await mkdir(join(workspace, "src"), { recursive: true });
    await mkdir(join(workspace, ".git", "hooks"), { recursive: true });
    await mkdir(join(workspace, ".agents"), { recursive: true });
    await mkdir(sibling, { recursive: true });
    await mkdir(artifacts, { recursive: true });
    await mkdir(external, { recursive: true });
    await writeFile(join(workspace, "src", "index.ts"), "export {};\n");
    await writeFile(join(external, "id_rsa"), "private");
    await symlink(external, join(workspace, "link-out"));
    await symlink(join(external, "authorized_keys"), join(workspace, "dangling-escape"));
    await symlink(join(external, "missing-dir"), join(workspace, "dangling-dir"));

    // P1 repro 1: read_file outside workspace must require approval ("ask").
    const outsideRead = agyHookPayload({
      hookEventName: "PreToolUse",
      conversationId: "c1",
      workspacePaths: [workspace],
      toolCall: { id: "t1", name: "read_file", args: { Path: join(external, "id_rsa") } },
    });
    assert.equal(outsideRead.may_require_approval, true);
    assert.deepEqual(agyHookOutput(outsideRead, true), { decision: "ask" });

    // Inside workspace read_file is allowed.
    const insideRead = agyHookPayload({
      hookEventName: "PreToolUse",
      conversationId: "c1",
      workspacePaths: [workspace],
      toolCall: { id: "t2", name: "read_file", args: { Path: join(workspace, "src", "index.ts") } },
    });
    assert.equal(insideRead.may_require_approval, undefined);
    assert.deepEqual(agyHookOutput(insideRead, true), { decision: "allow" });

    // P1 repro 2: empty workspacePaths & no artifactDirectoryPath fails closed ("ask").
    const noWorkspaceWrite = agyHookPayload({
      hookEventName: "PreToolUse",
      conversationId: "c1",
      workspacePaths: [],
      toolCall: { id: "t3", name: "write_file", args: { Path: join(external, "authorized_keys") } },
    });
    assert.equal(noWorkspaceWrite.may_require_approval, true);
    assert.deepEqual(agyHookOutput(noWorkspaceWrite, true), { decision: "ask" });

    // Missing Path fails closed ("ask").
    const missingPath = agyHookPayload({
      hookEventName: "PreToolUse",
      conversationId: "c1",
      workspacePaths: [workspace],
      toolCall: { id: "t4", name: "edit_file", args: {} },
    });
    assert.equal(missingPath.may_require_approval, true);
    assert.deepEqual(agyHookOutput(missingPath, true), { decision: "ask" });

    // P1 repro 3a: symlink inside workspace pointing outside must require approval for read & write.
    const symlinkRead = agyHookPayload({
      hookEventName: "PreToolUse",
      conversationId: "c1",
      workspacePaths: [workspace],
      toolCall: {
        id: "t5",
        name: "read_file",
        args: { Path: join(workspace, "link-out", "id_rsa") },
      },
    });
    assert.equal(symlinkRead.may_require_approval, true);
    assert.deepEqual(agyHookOutput(symlinkRead, true), { decision: "ask" });

    const symlinkWriteNew = agyHookPayload({
      hookEventName: "PreToolUse",
      conversationId: "c1",
      workspacePaths: [workspace],
      toolCall: {
        id: "t6",
        name: "write_file",
        args: { Path: join(workspace, "link-out", "nested", "pwn.txt") },
      },
    });
    assert.equal(symlinkWriteNew.may_require_approval, true);
    assert.deepEqual(agyHookOutput(symlinkWriteNew, true), { decision: "ask" });

    // P1 repro 3b: protected writes to .git/hooks/* or .agents/hooks.json must require approval.
    const gitHookWrite = agyHookPayload({
      hookEventName: "PreToolUse",
      conversationId: "c1",
      workspacePaths: [workspace],
      toolCall: {
        id: "t7",
        name: "write_file",
        args: { Path: join(workspace, ".git", "hooks", "pre-commit") },
      },
    });
    assert.equal(gitHookWrite.may_require_approval, true);
    assert.deepEqual(agyHookOutput(gitHookWrite, true), { decision: "ask" });

    const agyHooksWrite = agyHookPayload({
      hookEventName: "PreToolUse",
      conversationId: "c1",
      workspacePaths: [workspace],
      toolCall: {
        id: "t8",
        name: "edit_file",
        args: { Path: join(workspace, ".agents", "hooks.json") },
      },
    });
    assert.equal(agyHooksWrite.may_require_approval, true);
    assert.deepEqual(agyHookOutput(agyHooksWrite, true), { decision: "ask" });

    // Review round 2 P1: dangling symlinks (file or directory) must fail closed ("ask").
    const danglingFileWrite = agyHookPayload({
      hookEventName: "PreToolUse",
      conversationId: "c1",
      workspacePaths: [workspace],
      toolCall: {
        id: "t8a",
        name: "write_file",
        args: { Path: join(workspace, "dangling-escape") },
      },
    });
    assert.equal(danglingFileWrite.may_require_approval, true);
    assert.deepEqual(agyHookOutput(danglingFileWrite, true), { decision: "ask" });

    const danglingDirWrite = agyHookPayload({
      hookEventName: "PreToolUse",
      conversationId: "c1",
      workspacePaths: [workspace],
      toolCall: {
        id: "t8b",
        name: "write_file",
        args: { Path: join(workspace, "dangling-dir", "sub", "file.txt") },
      },
    });
    assert.equal(danglingDirWrite.may_require_approval, true);
    assert.deepEqual(agyHookOutput(danglingDirWrite, true), { decision: "ask" });

    // Review round 2 P2: case-insensitive variants, plugins, MCP configs, and nested .agents/.git.
    const protectedTargets = [
      join(workspace, ".agents", "HOOKS.JSON"),
      join(workspace, ".GIT", "hooks", "pre-commit"),
      join(workspace, ".agents", "mcp_config.json"),
      join(workspace, ".agents", "plugins", "p1", "hooks.json"),
      join(workspace, ".agents", "plugins", "p1", "mcp_config.json"),
      join(workspace, "subdir", ".agents", "hooks.json"),
    ];
    for (const [index, targetPath] of protectedTargets.entries()) {
      const protectedWrite = agyHookPayload({
        hookEventName: "PreToolUse",
        conversationId: "c1",
        workspacePaths: [workspace],
        toolCall: {
          id: `t8c-${index}`,
          name: "write_file",
          args: { Path: targetPath },
        },
      });
      assert.equal(protectedWrite.may_require_approval, true, targetPath);
      assert.deepEqual(agyHookOutput(protectedWrite, true), { decision: "ask" }, targetPath);
    }

    // Normal in-workspace and artifact directory writes are allowed.
    const normalWrite = agyHookPayload({
      hookEventName: "PreToolUse",
      conversationId: "c1",
      workspacePaths: [workspace],
      artifactDirectoryPath: artifacts,
      toolCall: { id: "t9", name: "write_file", args: { Path: join(artifacts, "plan.md") } },
    });
    assert.equal(normalWrite.may_require_approval, undefined);
    assert.deepEqual(agyHookOutput(normalWrite, true), { decision: "allow" });

    // Sibling prefix directory (/repo2 vs /repo) is rejected.
    const siblingWrite = agyHookPayload({
      hookEventName: "PreToolUse",
      conversationId: "c1",
      workspacePaths: [workspace],
      toolCall: { id: "t10", name: "write_file", args: { Path: join(sibling, "secret.txt") } },
    });
    assert.equal(siblingWrite.may_require_approval, true);
    assert.doesNotMatch(JSON.stringify(siblingWrite), /secret\.txt/);

    // BypassSandbox and missing CommandLine both fail closed to "ask".
    const elevatedCommand = agyHookPayload({
      hookEventName: "PreToolUse",
      conversationId: "c1",
      toolCall: {
        id: "t11",
        name: "run_command",
        args: { CommandLine: "git push", BypassSandbox: true },
      },
    });
    assert.equal(elevatedCommand.may_require_approval, true);
    assert.deepEqual(agyHookOutput(elevatedCommand, true), { decision: "ask" });

    const missingCommandLine = agyHookPayload({
      hookEventName: "PreToolUse",
      conversationId: "c1",
      toolCall: { id: "t12", name: "run_command", args: {} },
    });
    assert.equal(missingCommandLine.may_require_approval, true);
    assert.deepEqual(agyHookOutput(missingCommandLine, true), { decision: "ask" });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("agyHookPayload extracts Stop metadata and ignores unknown termination reasons", () => {
  const stop = agyHookPayload({
    hookEventName: "Stop",
    conversationId: "conv-2",
    executionNum: 1,
    terminationReason: "NO_TOOL_CALL",
    fullyIdle: true,
    continuationActive: false,
  });
  assert.equal(stop.hook_event_name, "Stop");
  assert.equal(stop.execution_num, 1);
  assert.equal(stop.termination_reason, "NO_TOOL_CALL");
  assert.equal(stop.fully_idle, true);
  assert.equal(stop.continuation_active, false);

  const unknownReason = agyHookPayload({
    hookEventName: "Stop",
    conversationId: "conv-2",
    terminationReason: "FUTURE_UNKNOWN",
  });
  assert.equal(unknownReason.termination_reason, undefined);
});

test("agy-hook sender posts redacted JSON and returns safe decisions", async (context) => {
  const received = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      received.push(JSON.parse(body));
      res.writeHead(200, { "content-type": "application/json" }).end('{"accepted":true}');
    });
  });
  context.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();

  const workspace = await mkdtemp(join(tmpdir(), "willump-agy-sender-"));
  context.after(() => rm(workspace, { recursive: true, force: true }));
  const insideFile = join(workspace, "a.txt");
  await writeFile(insideFile, "ok");

  const okResult = await runSender(
    JSON.stringify({
      hookEventName: "PreInvocation",
      conversationId: "conv-live",
      invocationNum: 2,
      lastUserInput: "private prompt",
    }),
    port,
  );
  assert.equal(okResult.code, 0);
  assert.equal(okResult.stdout, "{}\n");
  assert.equal(received.length, 1);
  assert.equal(received[0].hook_event_name, "PreInvocation");
  assert.equal(received[0].conversation_id, "conv-live");
  assert.doesNotMatch(JSON.stringify(received[0]), /private prompt/);

  const badJson = await runSender("{not-json", port);
  assert.equal(badJson.code, 0);
  assert.equal(badJson.stdout, "{}\n");

  const preToolSafe = await runSender(
    JSON.stringify({
      hookEventName: "PreToolUse",
      conversationId: "conv-live",
      workspacePaths: [workspace],
      toolCall: { id: "t1", name: "read_file", args: { Path: insideFile } },
    }),
    port,
    ["--event=PreToolUse"],
  );
  assert.equal(preToolSafe.code, 0);
  assert.deepEqual(JSON.parse(preToolSafe.stdout), { decision: "allow" });

  const preToolOutsideRead = await runSender(
    JSON.stringify({
      hookEventName: "PreToolUse",
      conversationId: "conv-live",
      workspacePaths: [workspace],
      toolCall: { id: "t1b", name: "read_file", args: { Path: "/etc/hosts" } },
    }),
    port,
    ["--event=PreToolUse"],
  );
  assert.equal(preToolOutsideRead.code, 0);
  assert.deepEqual(JSON.parse(preToolOutsideRead.stdout), { decision: "ask" });

  const preToolElevated = await runSender(
    JSON.stringify({
      hookEventName: "PreToolUse",
      conversationId: "conv-live",
      toolCall: {
        id: "t2",
        name: "run_command",
        args: { CommandLine: "git push", BypassSandbox: true },
      },
    }),
    port,
    ["--event=PreToolUse"],
  );
  assert.equal(preToolElevated.code, 0);
  assert.deepEqual(JSON.parse(preToolElevated.stdout), { decision: "ask" });

  const preToolBadJson = await runSender("{not-json", port, ["--event=PreToolUse"]);
  assert.equal(preToolBadJson.code, 0);
  assert.deepEqual(JSON.parse(preToolBadJson.stdout), { decision: "ask" });

  assert.deepEqual(
    agyHookOutput({ hook_event_name: "PreToolUse", tool_name: "mcp_custom" }, true),
    { decision: "ask" },
  );
  assert.deepEqual(agyHookOutput({ hook_event_name: "PostToolUse", tool_name: "read_file" }), {});
});
