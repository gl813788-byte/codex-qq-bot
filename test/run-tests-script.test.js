import assert from "node:assert/strict";
import test from "node:test";
import { buildTestArgs, chooseTestConcurrency } from "../scripts/run-tests.mjs";

const GIB = 1024 * 1024 * 1024;

test("tests run one file at a time on Android and scale elsewhere", () => {
  assert.equal(chooseTestConcurrency({ android: true, cpus: 8, availableBytes: 8 * GIB }), 1);
  assert.equal(chooseTestConcurrency({ android: false, cpus: 8, availableBytes: 16 * GIB }), 7);
  // Memory bounds the count: (2 GiB - 1 GiB reserve) / 256 MiB = 4.
  assert.equal(chooseTestConcurrency({ android: false, cpus: 8, availableBytes: 2 * GIB }), 4);
  assert.equal(chooseTestConcurrency({ android: false, cpus: 8, availableBytes: 512 * 1024 * 1024 }), 1);
  assert.equal(chooseTestConcurrency({ android: false, cpus: 4, availableBytes: null }), 3);
  assert.equal(chooseTestConcurrency({ android: false, cpus: 1 }), 1);
  // An explicit setting wins, also on Android; nonsense is ignored.
  assert.equal(chooseTestConcurrency({ android: true, cpus: 8, configured: "3" }), 3);
  assert.equal(chooseTestConcurrency({ android: true, cpus: 8, configured: "zero" }), 1);
  assert.equal(chooseTestConcurrency({ android: false, cpus: 8, availableBytes: 16 * GIB, configured: "0" }), 7);
});

test("a caller's own --test-concurrency is passed through untouched", () => {
  assert.deepEqual(buildTestArgs([], 2), ["--test", "--test-concurrency=2"]);
  assert.deepEqual(buildTestArgs(["test/a.test.js"], 1), ["--test", "--test-concurrency=1", "test/a.test.js"]);
  assert.deepEqual(buildTestArgs(["--test-concurrency=5"], 1), ["--test", "--test-concurrency=5"]);
  assert.deepEqual(buildTestArgs(["--experimental-test-coverage"], 1), ["--test", "--test-concurrency=1", "--experimental-test-coverage"]);
});
