#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

for (const root of ["src", "scripts", "skills", "examples"]) {
  if (!fs.existsSync(root)) continue;
  for (const file of walk(root)) {
    if (!/[.](?:js|mjs)$/.test(file)) continue;
    execFileSync(process.execPath, ["--check", file], { stdio: "inherit" });
  }
}

function walk(root) {
  const output = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const target = path.join(root, entry.name);
    if (entry.isDirectory()) output.push(...walk(target));
    else if (entry.isFile()) output.push(target);
  }
  return output;
}
