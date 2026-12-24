import { strict as assert } from "node:assert";
import { flag, flagValue } from "utils/flags.ts";
import { activityEnabled } from "utils/activity.ts";

Deno.test("an on/off setting is read whatever quotes, capitals or spaces the host adds", () => {
  for (const on of ["true", "TRUE", " True ", '"true"', "'true'", '" true "', "1", "yes", "on"]) {
    assert.equal(flagValue(on), true, on);
  }
  for (const off of ["false", "False", '"false"', "0", "no", "off"]) {
    assert.equal(flagValue(off), false, off);
  }
  // A note after the value arrives as part of it on most hosts.
  assert.equal(flagValue("true   # turns the Activity on"), true);
  assert.equal(flagValue('"false" # off for now'), false);
  assert.equal(flagValue("# true"), undefined);
  for (const unclear of [undefined, "", "  ", "maybe", '"', "truee"]) {
    assert.equal(flagValue(unclear), undefined, String(unclear));
  }

  const name = "DISCORD_ACTIVITY_ENABLED";
  const before = Deno.env.get(name);
  try {
    // A container env file keeps the quotes the example file is written with.
    Deno.env.set(name, '"true"');
    assert.equal(activityEnabled(), true);
    Deno.env.set(name, "nonsense");
    assert.equal(flag(name, false), false);
    assert.equal(flag(name, true), true);
    Deno.env.delete(name);
    assert.equal(activityEnabled(), false);
  } finally {
    if (before === undefined) Deno.env.delete(name);
    else Deno.env.set(name, before);
  }
});
