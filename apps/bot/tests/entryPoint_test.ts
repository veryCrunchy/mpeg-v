import { strict as assert } from "node:assert";
import { entryPointOf, keepAs, keptBody } from "utils/entryPoint.ts";
import FileActivityEntry from "../activityEntry.ts";

// What Discord creates by itself when Activities are switched on for an application.
const discords = {
  id: "1",
  application_id: "2",
  version: "3",
  type: 4,
  name: "Launch",
  description: "Launch MPEG-V",
  handler: 2,
  contexts: [0, 1, 2],
  integration_types: [0, 1],
  default_member_permissions: null,
  name_localizations: null,
  description_localizations: null,
};

Deno.test("an Entry Point command the application already has is sent back unchanged", () => {
  const commands = [{ type: 1, name: "help" }, discords, { type: 3, name: "File info" }];
  assert.equal(entryPointOf(commands), discords);
  assert.equal(entryPointOf([{ type: 1, name: "help" }]), undefined);
  assert.equal(entryPointOf(undefined), undefined);
  assert.equal(entryPointOf({ type: 4 }), undefined);

  assert.deepEqual(keptBody(discords), {
    type: 4,
    name: "Launch",
    description: "Launch MPEG-V",
    // Discord launches the Activity itself: that choice is not taken over.
    handler: 2,
    nsfw: undefined,
    contexts: [0, 1, 2],
    integration_types: [0, 1],
    name_localizations: undefined,
    description_localizations: undefined,
    default_member_permissions: null,
  });

  const kept = keepAs(new FileActivityEntry(), discords);
  assert.deepEqual(kept.toJSON(), keptBody(discords));
  assert.equal(kept.name, "Launch");
  // Its own command, where the bot provides the entry, is still the bot's.
  const own = new FileActivityEntry().toJSON();
  assert.equal(own.name, "launch");
  assert.equal(own.handler, 1);
});
