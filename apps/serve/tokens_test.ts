import { strict as assert } from "node:assert";

// The tokens are read once, when the module loads: each case loads it afresh.
async function tokens(env: Record<string, string | undefined>, tag: string) {
  const before = new Map(
    ["API_TOKEN", "CMS_TOKEN"].map((name) => [name, Deno.env.get(name)]),
  );
  try {
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
    return await import(`../mpeg-v/utils/index.ts?tokens=${tag}`);
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
}

Deno.test("the CMS has its own token, and the worker's secret is never sent to it once it does", async () => {
  const split = await tokens(
    { API_TOKEN: "worker-secret", CMS_TOKEN: " cms-token " },
    "split",
  );
  assert.equal(split.Authorization, "Bearer worker-secret");
  assert.equal(split.CmsAuthorization, "Bearer cms-token");
  // The worker lets in whoever shows its own secret, not the CMS's token.
  const asks = (value: string) =>
    new Request("http://worker.example/", {
      headers: { Authorization: value },
    });
  assert.ok(split.isAuthorized(asks("Bearer worker-secret")));
  assert.ok(!split.isAuthorized(asks("Bearer cms-token")));

  // Older setups have one token for both.
  const shared = await tokens(
    { API_TOKEN: "one-token", CMS_TOKEN: undefined },
    "shared",
  );
  assert.equal(shared.Authorization, "Bearer one-token");
  assert.equal(shared.CmsAuthorization, "Bearer one-token");

  // A CMS token alone opens the CMS and leaves the worker closed.
  const only = await tokens(
    { API_TOKEN: undefined, CMS_TOKEN: "cms-token" },
    "only",
  );
  assert.equal(only.Authorization, "");
  assert.equal(only.CmsAuthorization, "Bearer cms-token");
  assert.ok(!only.isAuthorized(asks("")));
});

Deno.test("a record the CMS does not take is one line that names the token to fix", async () => {
  const { cmsRefusal } = await tokens(
    { API_TOKEN: "worker-secret", CMS_TOKEN: undefined },
    "refusal",
  );
  assert.equal(
    cmsRefusal("science_installs was not recorded", 401),
    "science_installs was not recorded: the CMS answered 401. CMS_TOKEN is not set here, so API_TOKEN was sent, and the CMS does not know it. Set CMS_TOKEN to the CMS access token.",
  );
  assert.match(
    cmsRefusal("science_installs was not recorded", 401, true),
    /It does not accept CMS_TOKEN/,
  );
  assert.match(
    cmsRefusal("science_installs was not recorded", 403, true),
    /not allowed to do this/,
  );
  assert.equal(
    cmsRefusal("science_installs was not recorded", 500, true),
    "science_installs was not recorded: the CMS answered 500.",
  );
});
