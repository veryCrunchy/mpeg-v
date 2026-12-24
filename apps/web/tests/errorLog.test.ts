import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createError } from "h3";
import { sendReport, serverReport } from "../server/utils/errorLog";

test("only what this server failed at is reported, named by its route", () => {
  const event = { method: "POST", path: "/api/share/3f2a9c1e-7b64-4d0e-9a51-0c2d8e6f7a1b/upload?token=secret" } as const;
  // A refusal is the answer the request deserved.
  assert.equal(serverReport(createError({ statusCode: 404, statusMessage: "Not found" }), event), undefined);
  assert.equal(serverReport(createError({ statusCode: 401 }), event), undefined);

  const report = serverReport(new TypeError("boom"), event);
  assert.equal(report?.app, "web");
  assert.equal(report?.area, "POST /api/share/:id/upload");
  assert.equal(report?.name, "TypeError");
  assert.equal(report?.code, "500");
  assert.ok(!JSON.stringify(report).includes("secret"));

  const unavailable = serverReport(createError({ statusCode: 503, statusMessage: "This is unavailable right now." }), event);
  assert.equal(unavailable?.code, "503");
  assert.equal(serverReport(new Error("startup"))?.area, "server");
});

test("a report goes to the worker with the service token, and never throws", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Promise.reject(new Error("worker is down"));
  }) as typeof fetch;
  const service = { preferencesUrl: "http://worker.example/", preferencesToken: "synthetic-token" };
  sendReport(service, serverReport(new Error("boom")), fetcher);
  await new Promise((done) => setTimeout(done, 0));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "http://worker.example/errors");
  assert.equal((calls[0]!.init.headers as Record<string, string>).Authorization, "Bearer synthetic-token");

  // Nothing to report, or no worker to tell: nothing is sent.
  sendReport(service, undefined, fetcher);
  sendReport({ preferencesUrl: "", preferencesToken: "" }, serverReport(new Error("boom")), fetcher);
  assert.equal(calls.length, 1);
});
