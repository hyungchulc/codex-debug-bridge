#!/usr/bin/env node
import process from "node:process";
import { getConfig, loadDotEnv } from "../src/env.js";

loadDotEnv();
const config = getConfig();
const key = process.argv[2];
const allowed = new Set([
  "bridgePort",
  "codexAppPath",
  "codexRemoteDebugPort",
  "logDir",
]);
if (!allowed.has(key)) {
  console.error("runtime_value_not_allowed");
  process.exit(1);
}
process.stdout.write(String(config[key]));
