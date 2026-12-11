#!/usr/bin/env node

// Syntax check of every JavaScript source plus JSON parsing of the config.
// Files are parsed in this one process (vm.SourceTextModule for ES modules,
// vm.Script for CommonJS) instead of one `node --check` child per file:
// hundreds of child processes, four at a time, used to take down a whole
// Termux session on a phone (Android's phantom-process killer and memory
// spikes). Nothing is linked or evaluated, exactly like `node --check`.

import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, extname, join, relative } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const projectDir = fileURLToPath(new URL("..", import.meta.url));
const sourceRoots = ["src", "scripts", "test", "modules"];
const ignoredDirectories = new Set(["node_modules", "build", "runtime", "tmp", "vendor", ".git"]);

// Parsing an ES module without evaluating it needs vm.SourceTextModule,
// which Node offers behind --experimental-vm-modules: run once more with it.
if (typeof vm.SourceTextModule !== "function") {
  const result = spawnSync(process.execPath, ["--experimental-vm-modules", "--no-warnings", fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    stdio: "inherit"
  });
  process.exit(result.status ?? 1);
}

// The nearest package.json decides how a .js file loads; .mjs is always a module.
const packageTypes = new Map();

const sourceFiles = (await Promise.all(sourceRoots.map((root) => listFiles(join(projectDir, root)))))
  .flat()
  .filter((filePath) => [".js", ".mjs"].includes(extname(filePath)))
  .sort();

const jsonFiles = (await Promise.all([
  listFiles(join(projectDir, "config")),
  Promise.resolve([join(projectDir, "package.json")])
])).flat().filter((filePath) => extname(filePath) === ".json").sort();

const failures = [];
for (const filePath of sourceFiles) {
  const error = checkJavaScriptSyntax(filePath, await readFile(filePath, "utf8"));
  if (error) failures.push({ filePath, error });
}
for (const filePath of jsonFiles) {
  try {
    JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    failures.push({ filePath, error: error.message });
  }
}

if (failures.length > 0) {
  for (const failure of failures) {
    process.stderr.write(`check failed: ${relative(projectDir, failure.filePath)}\n${failure.error}\n`);
  }
  process.exitCode = 1;
} else {
  process.stdout.write(`Checked ${sourceFiles.length} JavaScript files and ${jsonFiles.length} JSON files.\n`);
}

// Returns null when the file parses, otherwise a short error with its line.
function checkJavaScriptSyntax(filePath, source, { moduleType = moduleTypeFor(filePath) } = {}) {
  try {
    if (moduleType === "module") {
      new vm.SourceTextModule(source, { identifier: pathToFileURL(filePath).href });
    } else {
      // CommonJS is wrapped the way Node loads it, so a top-level return parses.
      new vm.Script(`(function (exports, require, module, __filename, __dirname) {${stripHashbang(source)}\n})`, { filename: filePath });
    }
    return null;
  } catch (error) {
    if (!(error instanceof SyntaxError) && error?.name !== "SyntaxError") throw error;
    const location = String(error.stack || "").split("\n").find((line) => line.includes(filePath) || line.includes(pathToFileURL(filePath).href));
    return [location?.trim(), `${error.name}: ${error.message}`].filter(Boolean).join("\n");
  }
}

function stripHashbang(source) {
  return source.startsWith("#!") ? `//${source.slice(2)}` : source;
}

function moduleTypeFor(filePath) {
  if (extname(filePath) === ".mjs") return "module";
  if (extname(filePath) === ".cjs") return "commonjs";
  for (let directory = dirname(filePath); ; directory = dirname(directory)) {
    if (packageTypes.has(directory)) return packageTypes.get(directory);
    const manifest = join(directory, "package.json");
    if (existsSync(manifest)) {
      let type = "commonjs";
      try {
        type = JSON.parse(readFileSync(manifest, "utf8")).type === "module" ? "module" : "commonjs";
      } catch {
        // An unreadable manifest behaves like Node's default.
      }
      packageTypes.set(directory, type);
      return type;
    }
    if (dirname(directory) === directory) return "commonjs";
  }
}

async function listFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const output = [];
  for (const entry of entries) {
    if (entry.isDirectory() && ignoredDirectories.has(entry.name)) continue;
    const filePath = join(directory, entry.name);
    if (entry.isDirectory()) output.push(...await listFiles(filePath));
    else if (entry.isFile()) output.push(filePath);
  }
  return output;
}
