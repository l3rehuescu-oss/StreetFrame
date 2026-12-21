import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const en = JSON.parse(await readFile(new URL("../public/locales/en.json", import.meta.url), "utf8"));
const es = JSON.parse(await readFile(new URL("../public/locales/es.json", import.meta.url), "utf8"));

test("English and Spanish catalogs have matching keys and interpolation placeholders", () => {
  assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort());
  for (const key of Object.keys(en)) {
    const placeholders = (value) => [...value.matchAll(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g)].map((match) => match[1]).sort();
    assert.deepEqual(placeholders(es[key]), placeholders(en[key]), `placeholder mismatch for ${key}`);
  }
});

test("customer gallery and photographer workspace strings exist in both catalogs", () => {
  for (const key of [
    "gallery.preparing",
    "gallery.paidDownload",
    "gallery.selectionInvalid",
    "dashboard.createSession",
    "session.shareCode",
    "finance.reconciliationNote",
  ]) {
    assert.ok(en[key], `missing English translation: ${key}`);
    assert.ok(es[key], `missing Spanish translation: ${key}`);
  }
});
