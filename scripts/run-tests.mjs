#!/usr/bin/env node

// `npm test`: node --test with a concurrency that fits the host (named so
// node --test never discovers it as a test file). Every test
// file runs in its own Node process. On Android (Termux/PRoot) the phantom
// process killer and sudden memory spikes take down the whole Termux session
// (QQ protocol side, Hub and agent included), so there the files run one at
// a time; elsewhere concurrency follows CPUs and available memory. An
// explicit --test-concurrency or CODEX_REMOTE_CONTACT_TEST_CONCURRENCY wins.

import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readAvailableMemoryBytes } from "../src/host-memory.js";
import { isAndroidHost } from "../src/infrastructure/agent/agent-process-gate.js";

const MIB = 1024 * 1024;
// Headroom left for everything else, and what one test process may take.
const RESERVED_MB = 1024;
const PER_PROCESS_MB = 256;

export function chooseTestConcurrency({ android = false, cpus = 1, availableBytes = null, configured = "" } = {}) {
  const explicit = Math.trunc(Number(String(configured ?? "").trim()));
  if (String(configured ?? "").trim() && Number.isFinite(explicit) && explicit >= 1) return explicit;
  if (android) return 1;
  const byCpu = Math.max(1, Math.trunc(Number(cpus) || 1) - 1);
  if (!Number.isFinite(availableBytes) || availableBytes <= 0) return byCpu;
  const byMemory = Math.floor((availableBytes / MIB - RESERVED_MB) / PER_PROCESS_MB);
  return Math.max(1, Math.min(byCpu, byMemory));
}

export function buildTestArgs(args = [], concurrency = 1) {
  const passthrough = [...args];
  const hasConcurrency = passthrough.some((arg) => arg === "--test-concurrency" || arg.startsWith("--test-concurrency="));
  return ["--test", ...(hasConcurrency ? [] : [`--test-concurrency=${concurrency}`]), ...passthrough];
}

async function main() {
  const concurrency = chooseTestConcurrency({
    android: isAndroidHost(),
    cpus: availableParallelism(),
    availableBytes: await readAvailableMemoryBytes().catch(() => null),
    configured: process.env.CODEX_REMOTE_CONTACT_TEST_CONCURRENCY
  });
  const args = buildTestArgs(process.argv.slice(2), concurrency);
  const child = spawn(process.execPath, args, {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    stdio: "inherit"
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.on("exit", (code, signal) => {
    process.exitCode = signal ? 1 : code ?? 1;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
