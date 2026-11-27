import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const component = await readFile(
  new URL("../src/components/ConversionGroupSection.tsx", import.meta.url),
  "utf8",
);

test("long group names remain visible in collapsed and expanded headers", () => {
  const titleLine = component.split("\n").find((line) => line.includes("[overflow-wrap:anywhere]"));
  assert.ok(titleLine, "group title has a dedicated wrapping layout");
  assert.match(titleLine, /\{group\.name\}/);
  assert.doesNotMatch(titleLine, /\btruncate\b/);
});

test("group title and actions stay keyboard-focusable and wrap on small screens", () => {
  assert.match(component, /aria-expanded=\{expanded\}/);
  assert.match(component, /className="flex w-full min-w-0 items-start gap-2[^"]*sm:w-auto sm:flex-1"/);
  assert.match(component, /className="flex w-full flex-wrap items-center justify-start gap-1 sm:w-auto sm:shrink-0 sm:justify-end"/);
  assert.match(component, /focus-visible:ring-2 focus-visible:ring-primary/);
});
