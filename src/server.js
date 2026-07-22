import { loadDotEnv } from "./env.js";

process.umask(0o077);
loadDotEnv();
await import("./server-runtime.js");
