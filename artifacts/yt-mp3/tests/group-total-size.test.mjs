import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { getGroupTotalSizeLabel } from "../src/lib/group-size.ts";

const component = await readFile(
  new URL("../src/components/ConversionGroupSection.tsx", import.meta.url),
  "utf8",
);

test("sums member file sizes and formats the group total", () => {
  assert.equal(
    getGroupTotalSizeLabel([{ fileSizeBytes: 1024 }, { fileSizeBytes: 1536 }]),
    "2.5 KB",
  );
});

test("ignores members without a known file size", () => {
  assert.equal(
    getGroupTotalSizeLabel([{ fileSizeBytes: 1024 }, { fileSizeBytes: null }, {}]),
    "1 KB",
  );
});

test("returns no label when no member has a known file size", () => {
  assert.equal(getGroupTotalSizeLabel([{ fileSizeBytes: null }, {}]), null);
  assert.equal(getGroupTotalSizeLabel([]), null);
});

test("group header displays the total size badge beside the group name", () => {
  assert.match(component, /getGroupTotalSizeLabel\(members\)/);
  assert.match(component, /data-testid=\{`group-total-size-\$\{group\.id\}`\}/);
});
