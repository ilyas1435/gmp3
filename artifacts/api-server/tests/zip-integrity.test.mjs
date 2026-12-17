import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNamedZipAtomically } from "../src/lib/zip-archive.ts";
import { verifyZipFile } from "../src/lib/zip-integrity.ts";

test("verifyZipFile accepts a valid archive and rejects missing/corrupt archives", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gmp3-zip-test-"));
  try {
    const source = join(dir, "hello.txt");
    writeFileSync(source, "hello world");
    const zipPath = join(dir, "bundle.zip");
    await createNamedZipAtomically(zipPath, [{ path: source, name: "hello.txt" }]);

    assert.equal(verifyZipFile(zipPath), true);
    assert.equal(verifyZipFile(join(dir, "missing.zip")), false);

    // Truncating a valid ZIP must fail the integrity check.
    const bytes = readFileSync(zipPath);
    const corruptPath = join(dir, "corrupt.zip");
    writeFileSync(corruptPath, bytes.subarray(0, Math.max(1, bytes.length - 10)));
    assert.equal(verifyZipFile(corruptPath), false);

    // Without `unzip` on PATH, integrity checks fall back to Python's zipfile.
    const pythonPath = execFileSync("python3", ["-c", "import sys; print(sys.executable)"], {
      encoding: "utf8",
    }).trim();
    const binDir = join(dir, "bin");
    mkdirSync(binDir);
    symlinkSync(pythonPath, join(binDir, "python3"));
    const savedPath = process.env.PATH;
    try {
      process.env.PATH = binDir;
      assert.equal(verifyZipFile(zipPath), true);
      assert.equal(verifyZipFile(corruptPath), false);
    } finally {
      process.env.PATH = savedPath;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
