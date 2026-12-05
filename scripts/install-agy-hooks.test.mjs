import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGY_TOOL_MATCHER } from "./agy-hook-payload.mjs";
import {
  AGY_HOOK_NAME,
  installAgyHooks,
  resolveAgyHooksTarget,
  updateAgyHookConfig,
} from "./install-agy-hooks.mjs";

test("updateAgyHookConfig builds valid agy hooks structure and preserves unrelated hooks", () => {
  const existing = {
    "lint-checker": {
      PostToolUse: [
        {
          matcher: "edit_file",
          hooks: [{ type: "command", command: "./scripts/lint.sh" }],
        },
      ],
    },
  };
  const installed = updateAgyHookConfig(existing, {
    command: '"/usr/bin/node" "/repo/scripts/agy-hook.mjs"',
  });

  // Original input must not be mutated.
  assert.equal(existing[AGY_HOOK_NAME], undefined);
  assert.deepEqual(installed["lint-checker"], existing["lint-checker"]);

  const spec = installed[AGY_HOOK_NAME];
  assert.equal(spec.enabled, true);
  for (const flatEvent of ["SessionStart", "PreInvocation", "PostInvocation", "Stop"]) {
    assert.equal(spec[flatEvent].length, 1);
    assert.equal(spec[flatEvent][0].type, "command");
    assert.equal(spec[flatEvent][0].timeout, 2);
  }
  for (const groupedEvent of ["PreToolUse", "PostToolUse"]) {
    assert.equal(spec[groupedEvent].length, 1);
    assert.equal(spec[groupedEvent][0].matcher, AGY_TOOL_MATCHER);
    assert.equal(spec[groupedEvent][0].hooks[0].type, "command");
    assert.equal(spec[groupedEvent][0].hooks[0].timeout, 2);
  }
  assert.match(spec.PreToolUse[0].hooks[0].command, /--event=PreToolUse$/);
  assert.doesNotMatch(spec.PostToolUse[0].hooks[0].command, /--event=PreToolUse$/);

  const removed = updateAgyHookConfig(installed, {
    command: '"/usr/bin/node" "/repo/scripts/agy-hook.mjs"',
    uninstall: true,
  });
  assert.equal(removed[AGY_HOOK_NAME], undefined);
  assert.deepEqual(removed["lint-checker"], existing["lint-checker"]);
});

test("installAgyHooks creates, stays idempotent, backs up changes, and rejects invalid JSON", async () => {
  const dir = await mkdtemp(join(tmpdir(), "willump-agy-hooks-"));
  const target = join(dir, ".agents", "hooks.json");
  try {
    const first = await installAgyHooks({
      target,
      executable: "/bin/node",
      sender: "/repo/scripts/agy-hook.mjs",
    });
    assert.equal(first, true);

    const second = await installAgyHooks({
      target,
      executable: "/bin/node",
      sender: "/repo/scripts/agy-hook.mjs",
    });
    assert.equal(second, false);

    const removed = await installAgyHooks({
      target,
      uninstall: true,
      executable: "/bin/node",
      sender: "/repo/scripts/agy-hook.mjs",
    });
    assert.equal(removed, true);
    const files = await readdir(join(dir, ".agents"));
    assert.ok(files.some((name) => name.startsWith("hooks.json.") && name.endsWith(".bak")));
    assert.deepEqual(JSON.parse(await readFile(target, "utf8")), {});

    await writeFile(target, "{invalid");
    await assert.rejects(
      installAgyHooks({
        target,
        executable: "/bin/node",
        sender: "/repo/scripts/agy-hook.mjs",
      }),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolveAgyHooksTarget maps project and global config paths", () => {
  assert.match(resolveAgyHooksTarget(false), /\.agents[/\\]hooks\.json$/);
  assert.equal(
    resolveAgyHooksTarget(true, { ANTIGRAVITY_CONFIG_DIR: "/custom/config" }),
    join("/custom/config", "hooks.json"),
  );
});
