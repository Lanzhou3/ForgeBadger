import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  assertSafeWorkspaceRelativePath,
  materializeWorkspacePaths,
  readWorkspaceConfig,
  runWorkspaceSetupCommand,
} from "../src/services/workspace-config.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("workspace-config (forgebadger.json)", () => {
  it("returns present=false when forgebadger.json is absent", () => {
    const root = makeTempDir("fb-ws-cfg-");
    const result = readWorkspaceConfig(root);
    assert.deepEqual(result, { present: false, config: null });
  });

  it("parses a valid forgebadger.json and rejects unknown keys or non-loopback previewUrl", () => {
    const root = makeTempDir("fb-ws-cfg-");
    fs.writeFileSync(
      path.join(root, "forgebadger.json"),
      JSON.stringify({
        version: 1,
        sharedPaths: ["node_modules", ".cache/turbo/"],
        copyPaths: [".env.example"],
        setupCommand: "echo ready",
        previewUrl: "http://127.0.0.1:3000",
      }),
    );
    const valid = readWorkspaceConfig(root);
    assert.equal(valid.present, true);
    assert.equal(valid.error, undefined);
    assert.deepEqual(valid.config?.sharedPaths, ["node_modules", ".cache/turbo"]);
    assert.equal(valid.config?.previewUrl, "http://127.0.0.1:3000");

    fs.writeFileSync(
      path.join(root, "forgebadger.json"),
      JSON.stringify({ previewUrl: "https://evil.example.com" }),
    );
    const badPreview = readWorkspaceConfig(root);
    assert.equal(badPreview.present, true);
    assert.equal(badPreview.config, null);
    assert.match(badPreview.error ?? "", /loopback/i);

    fs.writeFileSync(
      path.join(root, "forgebadger.json"),
      JSON.stringify({ unknownField: true }),
    );
    const unknownKey = readWorkspaceConfig(root);
    assert.equal(unknownKey.present, true);
    assert.equal(unknownKey.config, null);
    assert.ok(unknownKey.error);
  });

  it("rejects symlinked or oversized forgebadger.json", () => {
    const root = makeTempDir("fb-ws-cfg-");
    const outside = makeTempDir("fb-ws-outside-");
    const target = path.join(outside, "real.json");
    fs.writeFileSync(target, JSON.stringify({ version: 1 }));
    fs.symlinkSync(target, path.join(root, "forgebadger.json"));

    const symResult = readWorkspaceConfig(root);
    assert.equal(symResult.present, true);
    assert.equal(symResult.config, null);
    assert.match(symResult.error ?? "", /non-symlink/i);

    fs.unlinkSync(path.join(root, "forgebadger.json"));
    fs.writeFileSync(path.join(root, "forgebadger.json"), "a".repeat(70_000));
    const bigResult = readWorkspaceConfig(root);
    assert.equal(bigResult.present, true);
    assert.equal(bigResult.config, null);
    assert.match(bigResult.error ?? "", /exceeds/i);
  });

  it("rejects path traversal, .git, absolute paths, and protected CLI hooks", () => {
    for (const bad of [
      "../escape",
      "/etc/passwd",
      "C:\\Windows\\System32",
      ".git",
      ".git/hooks",
      ".claude/settings.local.json",
      ".codex/hooks.json",
      "forgebadger.json",
    ]) {
      assert.throws(() => assertSafeWorkspaceRelativePath(bad), /Invalid|relative|traversal|\.git|protected/i);
    }
  });

  it("materializes sharedPaths as symlinks and copyPaths as copies without overwriting tracked files or escaping root", () => {
    const source = makeTempDir("fb-ws-src-");
    const worktree = makeTempDir("fb-ws-wt-");
    const outside = makeTempDir("fb-ws-out-");

    fs.mkdirSync(path.join(source, "node_modules/pkg"), { recursive: true });
    fs.writeFileSync(path.join(source, "node_modules/pkg/index.js"), "export const x = 1;\n");
    fs.writeFileSync(path.join(source, ".env.local"), "PORT=3000\n");
    fs.writeFileSync(path.join(worktree, ".env.local"), "EXISTING=1\n");
    fs.writeFileSync(path.join(source, "seed.txt"), "hello\n");

    // Symlink inside source pointing outside must be skipped with warning.
    fs.writeFileSync(path.join(outside, "secret.txt"), "secret\n");
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(source, "escape-link"));

    const result = materializeWorkspacePaths(source, worktree, {
      sharedPaths: ["node_modules", "escape-link"],
      copyPaths: [".env.local", "seed.txt"],
    });

    assert.deepEqual(result.linked, ["node_modules"]);
    assert.deepEqual(result.copied, ["seed.txt"]);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0]!, /outside project root|escapes approved project root/i);
    assert.equal(fs.lstatSync(path.join(worktree, "node_modules")).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(path.join(worktree, "seed.txt"), "utf8"), "hello\n");
    // Existing target is preserved.
    assert.equal(fs.readFileSync(path.join(worktree, ".env.local"), "utf8"), "EXISTING=1\n");
  });

  it("runs setupCommand with secret-free sandboxCommandEnv (does not leak FORGEBADGER_MASTER_KEY)", async () => {
    const worktree = makeTempDir("fb-ws-cmd-");
    const prevMasterKey = process.env.FORGEBADGER_MASTER_KEY;
    const prevCustomSecret = process.env.MY_API_SECRET;
    process.env.FORGEBADGER_MASTER_KEY = "super-secret-master-key";
    process.env.MY_API_SECRET = "super-secret-token";

    try {
      const res = await runWorkspaceSetupCommand(
        worktree,
        "node -e \"console.log(JSON.stringify({ mk: process.env.FORGEBADGER_MASTER_KEY ?? null, sec: process.env.MY_API_SECRET ?? null }))\"",
      );
      assert.equal(res.ok, true);
      const parsed = JSON.parse(res.output) as { mk: string | null; sec: string | null };
      assert.equal(parsed.mk, null);
      assert.equal(parsed.sec, null);
    } finally {
      if (prevMasterKey === undefined) delete process.env.FORGEBADGER_MASTER_KEY;
      else process.env.FORGEBADGER_MASTER_KEY = prevMasterKey;
      if (prevCustomSecret === undefined) delete process.env.MY_API_SECRET;
      else process.env.MY_API_SECRET = prevCustomSecret;
    }
  });
});
