#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { getConfig, loadDotEnv } from "../src/env.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
process.chdir(root);
loadDotEnv(path.join(root, ".env"));
const config = getConfig();
const route = String(process.argv[2] || "");
if (!route.startsWith("/") || route.includes("?")) throw new Error("operator_route_must_be_a_path");
const token = fs.readFileSync(path.resolve(config.bridgeAuthTokenFile), "utf8").trim();
if (!token) throw new Error("bridge_operator_token_empty");
const rawBody = process.argv[3];
const method = rawBody == null ? "GET" : "POST";
const body = rawBody == null ? undefined : JSON.stringify(JSON.parse(rawBody));
const response = await fetch(`http://${config.bridgeHost}:${config.bridgePort}${route}`, {
  method,
  headers: {
    authorization: `Bearer ${token}`,
    ...(body ? { "content-type": "application/json" } : {}),
  },
  body,
});
const text = await response.text();
if (!response.ok) {
  console.error(text);
  process.exitCode = 1;
} else {
  console.log(text);
}
