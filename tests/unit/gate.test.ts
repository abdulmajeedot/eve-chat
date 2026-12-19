import assert from "node:assert/strict";
import { test } from "node:test";
import { ALL_TABS, nothing, questionFor, withGrant } from "../../apps/web/src/browser/gate.ts";

const place = (more = {}) => ({ site: "example.com", title: "Example", sends: false, ...more });

test("listing tabs asks once per chat", () => {
  const asked = questionFor("list_tabs", {}, undefined, nothing(), "full", "List tabs");
  assert.ok(asked);
  const granted = withGrant(nothing(), asked.yes ?? {});
  assert.ok(granted.read.includes(ALL_TABS));
  assert.equal(questionFor("list_tabs", {}, undefined, granted, "full", "List tabs"), undefined);
});

test("something that sends is asked about even on a site you allowed", () => {
  const allowed = withGrant(nothing(), { act: ["example.com"], read: ["example.com"] });
  assert.equal(questionFor("click", { ref: 1 }, place(), allowed, "full", "Click"), undefined);
  assert.ok(questionFor("click", { ref: 1 }, place({ sends: true }), allowed, "full", "Click"));
  assert.ok(questionFor("select_option", { ref: 1 }, place({ sends: true }), allowed, "full", "Pick"));
});

test("reading another site's tab asks first", () => {
  assert.ok(questionFor("read_page", {}, place(), nothing(), "ask", "Read"));
  assert.equal(questionFor("read_page", {}, place({ own: true }), nothing(), "ask", "Read"), undefined);
});
