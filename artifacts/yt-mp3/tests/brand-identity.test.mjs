import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const [html, home, settings, mark, favicon] = await Promise.all([
  read("../index.html"),
  read("../src/pages/home.tsx"),
  read("../src/pages/settings.tsx"),
  read("../src/components/BrandMark.tsx"),
  read("../public/favicon.svg"),
]);

test("browser title and favicon use the MP3Coffee identity", () => {
  assert.match(html, /<title>MP3Coffee — YouTube to MP3<\/title>/);
  assert.match(html, /rel="icon" type="image\/svg\+xml" href="%BASE_URL%favicon\.svg"/);
  assert.match(favicon, /viewBox="0 0 48 48"/);
  assert.match(favicon, /#261A32/);
  assert.match(favicon, /#E9A563/);
  assert.match(favicon, /#FFF0D5/);
  assert.match(mark, /M13\.5 25V19a10\.5 10\.5 0 0 1 21 0v6/);
  assert.match(favicon, /M13\.5 25V19a10\.5 10\.5 0 0 1 21 0v6/);
  assert.doesNotMatch(mark, /<circle cx="18\.3"/);
  assert.doesNotMatch(favicon, /<circle cx="18\.3"/);
});

test("home and settings headers share the reusable SVG mark and brand name", () => {
  assert.match(home, /<BrandMark className="h-9 w-9 shrink-0" \/>/);
  assert.match(settings, /<BrandMark className="h-8 w-8 shrink-0" \/>/);
  assert.match(home, /<h1[^>]*>MP3Coffee<\/h1>/);
  assert.match(settings, /tracking-tight">MP3Coffee<\/span>/);
  assert.match(mark, /<svg[\s\S]*?viewBox="0 0 48 48"[\s\S]*?aria-hidden="true"/);
  assert.match(mark, /focusable="false"/);
});

test("branding changes leave version labels and settings navigation in place", () => {
  assert.match(home, /__APP_VERSION__/);
  assert.match(settings, /__APP_VERSION__/);
  assert.match(home, /href="\/settings"/);
  assert.match(settings, /href="\/"/);
  assert.doesNotMatch(home, /MP3 Converter/);
  assert.doesNotMatch(settings, /MP3 Converter/);
});
