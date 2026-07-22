#!/usr/bin/env node
import path from "node:path";
import process from "node:process";
import { validateAuthorityDirectory } from "../src/authority-files.js";

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: node scripts/validate-authority.js [DIRECTORY]");
    console.log("DIRECTORY defaults to BRIDGE_AUTHORITY_DIR when that variable is set.");
    return;
  }
  if (args.length > 1 || args[0]?.startsWith("--")) throw new Error("invalid_arguments");
  const source = args[0] || process.env.BRIDGE_AUTHORITY_DIR || "";
  if (!source) throw new Error("Usage: node scripts/validate-authority.js [DIRECTORY]");
  const result = validateAuthorityDirectory(path.resolve(source));
  console.log(JSON.stringify(result, null, 2));
}
