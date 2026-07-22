import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  AUTHORITY_FILE_NAMES,
  authorityFilesFromDirectory,
  validateAuthorityDirectory,
} from "../src/authority-files.js";
import { initializeAuthorityDirectory } from "../src/authority-init.js";

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test("initializes the canonical seven authority files in fixed order", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-authority-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const output = path.join(root, "authority");
  const result = initializeAuthorityDirectory({
    outputDirectory: output,
    templateDirectory: path.join(projectRoot, "templates", "authority"),
    answers: { assistantName: "Atlas", userName: "Example User" },
  });

  assert.deepEqual(result.files.map((item) => item.title), AUTHORITY_FILE_NAMES);
  assert.equal(fs.statSync(output).mode & 0o777, 0o700);
  for (const name of AUTHORITY_FILE_NAMES) {
    assert.equal(fs.statSync(path.join(output, name)).mode & 0o777, 0o600);
  }
  assert.match(fs.readFileSync(path.join(output, "IDENTITY.md"), "utf8"), /Atlas/);
  assert.match(fs.readFileSync(path.join(output, "USER.md"), "utf8"), /Example User/);
  assert.match(fs.readFileSync(path.join(output, "AGENTS.md"), "utf8"), /Pre-authorized reversible work/);
  assert.match(fs.readFileSync(path.join(output, "SOURCE_RULES.md"), "utf8"), /Always freshly verify/);
  assert.match(fs.readFileSync(path.join(output, "WORKFLOW_AUTO.md"), "utf8"), /Completion proof is/);
  assert.equal(validateAuthorityDirectory(output).ok, true);
});

test("does not overwrite authority files without force", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-authority-overwrite-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const options = {
    outputDirectory: path.join(root, "authority"),
    templateDirectory: path.join(projectRoot, "templates", "authority"),
  };
  initializeAuthorityDirectory(options);
  assert.throws(() => initializeAuthorityDirectory(options), /authority_files_already_exist/);
});

test("force mode never follows an authority-file symlink", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-authority-force-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const output = path.join(root, "authority");
  const templateDirectory = path.join(projectRoot, "templates", "authority");
  initializeAuthorityDirectory({ outputDirectory: output, templateDirectory });
  const outside = path.join(root, "outside.md");
  fs.writeFileSync(outside, "do not overwrite\n", { mode: 0o600 });
  fs.unlinkSync(path.join(output, "USER.md"));
  fs.symlinkSync(outside, path.join(output, "USER.md"));
  assert.throws(
    () => initializeAuthorityDirectory({ outputDirectory: output, templateDirectory, force: true }),
    /authority_output_file_must_be_regular:USER\.md/,
  );
  assert.equal(fs.readFileSync(outside, "utf8"), "do not overwrite\n");
});

test("force mode rejects a dangling authority-file symlink without creating its target", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-authority-dangling-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const output = path.join(root, "authority");
  const templateDirectory = path.join(projectRoot, "templates", "authority");
  initializeAuthorityDirectory({ outputDirectory: output, templateDirectory });
  const outside = path.join(root, "outside-must-not-exist.md");
  fs.unlinkSync(path.join(output, "USER.md"));
  fs.symlinkSync(outside, path.join(output, "USER.md"));
  assert.throws(
    () => initializeAuthorityDirectory({ outputDirectory: output, templateDirectory, force: true }),
    /authority_output_file_must_be_regular:USER\.md/,
  );
  assert.equal(fs.existsSync(outside), false);
});

test("fails closed for missing, empty, permissive, or symlinked authority files", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-authority-invalid-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  for (const name of AUTHORITY_FILE_NAMES) {
    fs.writeFileSync(path.join(root, name), "content\n", { mode: 0o600 });
  }
  fs.unlinkSync(path.join(root, "SOUL.md"));
  assert.throws(() => authorityFilesFromDirectory(root), /authority_file_missing:SOUL\.md/);
  fs.writeFileSync(path.join(root, "SOUL.md"), "", { mode: 0o600 });
  assert.throws(() => authorityFilesFromDirectory(root), /authority_file_empty:SOUL\.md/);
  fs.writeFileSync(path.join(root, "SOUL.md"), "content\n", { mode: 0o644 });
  fs.chmodSync(path.join(root, "SOUL.md"), 0o644);
  assert.throws(() => authorityFilesFromDirectory(root), /permissions_must_be_0600/);
  fs.unlinkSync(path.join(root, "SOUL.md"));
  fs.symlinkSync(path.join(root, "AGENTS.md"), path.join(root, "SOUL.md"));
  assert.throws(() => authorityFilesFromDirectory(root), /must_be_regular/);
});

test("rejects unexpected files and unresolved placeholders", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-authority-extra-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  for (const name of AUTHORITY_FILE_NAMES) {
    fs.writeFileSync(path.join(root, name), "content\n", { mode: 0o600 });
  }
  fs.writeFileSync(path.join(root, "EXTRA.md"), "extra\n", { mode: 0o600 });
  assert.throws(() => authorityFilesFromDirectory(root), /unexpected_entries/);
  fs.unlinkSync(path.join(root, "EXTRA.md"));
  fs.writeFileSync(path.join(root, "USER.md"), "{{USER_NAME}}\n", { mode: 0o600 });
  assert.throws(() => authorityFilesFromDirectory(root), /unresolved_placeholder:USER\.md/);
});

test("authority CLIs show help and preflight existing output before interactive input", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-authority-cli-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const output = path.join(root, "authority");
  fs.mkdirSync(output, { mode: 0o700 });
  fs.writeFileSync(path.join(output, "AGENTS.md"), "existing\n", { mode: 0o600 });

  const initScript = path.join(projectRoot, "scripts", "init-authority.js");
  const validateScript = path.join(projectRoot, "scripts", "validate-authority.js");
  const help = spawnSync(process.execPath, [validateScript, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage:/);
  assert.doesNotMatch(help.stderr, /Error:|at file:/);

  const conflict = spawnSync(process.execPath, [initScript, "--output", output], {
    encoding: "utf8",
    input: "",
  });
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /^authority_files_already_exist\s*$/);
  assert.doesNotMatch(conflict.stderr, /Interactive input is unavailable|at file:/);

  const missingValue = spawnSync(process.execPath, [initScript, "--output"], { encoding: "utf8" });
  assert.equal(missingValue.status, 1);
  assert.match(missingValue.stderr, /^--output_value_required\s*$/);
  assert.doesNotMatch(missingValue.stderr, /at file:/);
});
