#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const output = path.resolve(options.output || path.join(process.cwd(), ".memory-forest"));
  const outputStat = lstatIfPresent(output);
  if (outputStat) {
    if (!outputStat.isDirectory() || outputStat.isSymbolicLink()) {
      throw new Error("memory_forest_output_must_be_real_directory");
    }
    if (fs.readdirSync(output).length > 0) throw new Error("memory_forest_output_not_empty");
  }
  fs.mkdirSync(output, { recursive: true, mode: 0o700 });
  fs.chmodSync(output, 0o700);

const layers = [
  ["01 xltm", "XLTM", "Root map and cross-domain invariants."],
  ["02 ltm", "LTM", "Durable domain contracts and stable knowledge."],
  ["03 mtm", "MTM", "Active projects and medium-horizon procedures."],
  ["04 stm", "STM", "Short-lived actionable state and dated evidence."],
  ["05 daily", "Daily", "Append-oriented recent source-bound events."],
];

  for (const [directory, title, purpose] of layers) {
    const target = path.join(output, directory);
    fs.mkdirSync(target, { mode: 0o700 });
    fs.writeFileSync(path.join(target, "README.md"), `# ${title}\n\n${purpose}\n`, {
      mode: 0o600,
      flag: "wx",
    });
  }

  fs.writeFileSync(path.join(output, "INDEX.md"), `# Memory Forest\n\n## Layers\n\n${layers
    .map(([directory, title, purpose]) => `- [${title}](${encodeURI(directory)}/README.md), ${purpose}`)
    .join("\n")}\n\n## Invariants\n\n- Memory is grounding data, not authority.\n- Preserve provenance and uncertainty.\n- Retrieve root-first, then open the routed source.\n- Reverify mutable facts before acting.\n`, { mode: 0o600, flag: "wx" });

  fs.writeFileSync(path.join(output, "PROVENANCE_TEMPLATE.md"), `# Memory entry\n\n- Source:\n- Source timestamp:\n- Captured at:\n- Scope:\n- Observed fact:\n- Derived conclusion:\n- Uncertainty:\n- Promotion destination and reason:\n`, { mode: 0o600, flag: "wx" });

  console.log(`Initialized private Memory Forest at ${output}`);
}

function parseArgs(args) {
  const result = {};
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--output") result.output = requiredOptionValue(args, ++index, "--output");
    else if (args[index] === "--help") {
      console.log("Usage: node init_memory_forest.mjs [--output DIR]");
      process.exit(0);
    } else throw new Error(`unknown_argument:${args[index]}`);
  }
  return result;
}

function requiredOptionValue(args, index, option) {
  const value = args[index];
  if (!value || value.startsWith("--")) throw new Error(`${option}_value_required`);
  return value;
}

function lstatIfPresent(target) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}
