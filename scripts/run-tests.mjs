import { globSync } from "node:fs";
import { resolve } from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";
import { parseArgs } from "node:util";

const DEFAULT_PATTERNS = [
  "server/*.test.ts",
  "server/sources/codex/*.test.ts",
  "server/sources/hooks/*.test.ts",
  "scripts/*.test.mjs",
];

function parseTestPattern(raw) {
  const regexLiteral = /^\/(.+)\/([dgimsuvy]*)$/.exec(raw);
  return regexLiteral ? new RegExp(regexLiteral[1], regexLiteral[2]) : new RegExp(raw);
}

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  strict: true,
  options: {
    "test-name-pattern": { type: "string", multiple: true },
    "test-skip-pattern": { type: "string", multiple: true },
    only: { type: "boolean" },
  },
});

const patterns = positionals.length > 0 ? positionals : DEFAULT_PATTERNS;
const files = [
  ...new Set(patterns.flatMap((pattern) => globSync(pattern)).map((file) => resolve(file))),
].sort();

if (files.length === 0) {
  console.error("No test files matched:", patterns.join(", "));
  process.exit(1);
}

const testNamePatterns = values["test-name-pattern"]?.map(parseTestPattern);
const testSkipPatterns = values["test-skip-pattern"]?.map(parseTestPattern);

const stream = run({
  files,
  isolation: "none",
  concurrency: true,
  ...(values.only ? { only: true } : {}),
  ...(testNamePatterns?.length ? { testNamePatterns } : {}),
  ...(testSkipPatterns?.length ? { testSkipPatterns } : {}),
});

stream.on("test:fail", () => {
  process.exitCode = 1;
});
stream.on("error", (error) => {
  console.error(error);
  process.exitCode = 1;
});

stream.compose(spec).pipe(process.stdout);
