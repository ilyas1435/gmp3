import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { runInThisContext } from "node:vm";
import { build } from "esbuild";

function evaluate(bundle) {
  const module = { exports: {} };
  runInThisContext(`(function(require,module,exports){${bundle}\n})`)(
    createRequire(import.meta.url), module, module.exports,
  );
  return module.exports;
}

async function bundle(entry) {
  const output = await build({
    entryPoints: [new URL(entry, import.meta.url).pathname],
    platform: "node", format: "cjs", bundle: true, write: false,
  });
  return output.outputFiles[0].text;
}

const api = evaluate(await bundle("../src/lib/audiomack.ts"));

test("parses both Audiomack song URL shapes", () => {
  assert.deepEqual(
    api.parseAudiomackSongUrl("https://audiomack.com/nasheedlover12/song/aly-drb-aljhad"),
    { artist: "nasheedlover12", slug: "aly-drb-aljhad" },
  );
  assert.deepEqual(
    api.parseAudiomackSongUrl("https://www.audiomack.com/song/roosh-williams/extraordinary"),
    { artist: "roosh-williams", slug: "extraordinary" },
  );
});

test("rejects album URLs and non-Audiomack hosts", () => {
  assert.equal(api.parseAudiomackSongUrl("https://audiomack.com/nasheedlover12/album/foo"), null);
  assert.equal(api.parseAudiomackSongUrl("https://example.com/nasheedlover12/song/foo"), null);
  assert.equal(api.parseAudiomackSongUrl("not a url"), null);
});

test("OAuth 1.0a signature matches the reference vector", () => {
  const url = api.buildOAuth1SignedUrl(
    "https://api.audiomack.com/v1/music/song/nasheedlover12/aly-drb-aljhad",
    {},
    {
      consumerKey: "audiomack-web",
      consumerSecret: "bd8a07e9f23fbe9d808646b730f89b8e",
      timestamp: 1700000000,
      nonce: "fixednonce123456",
    },
  );
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("oauth_signature"), "qGWQVKJrXCp8eHqkR++qsZAqaC0=");
  assert.equal(parsed.searchParams.get("oauth_consumer_key"), "audiomack-web");
  assert.equal(parsed.searchParams.get("oauth_timestamp"), "1700000000");
});
