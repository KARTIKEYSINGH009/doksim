import { describe, expect, it } from "vitest";
import { runHealthCheck } from "@/lib/observability/health";

describe("P0.6 Extended /api/health Endpoint", () => {
  it("shallow check returns 200 OK with zero secrets exposed", async () => {
    const res = await runHealthCheck(false, { sentryConfigured: true });
    expect(res.statusCode).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.sentryConfigured).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain("https://");
  });

  it("deep check returns 200 ok when Redis and DB pings succeed", async () => {
    const res = await runHealthCheck(true, {
      redisPing: async () => true,
      dbPing: async () => true,
      sentryConfigured: false,
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.checks).toEqual({ redis: "ok", database: "ok" });
  });

  it("deep check returns 503 degraded when Redis ping fails", async () => {
    const res = await runHealthCheck(true, {
      redisPing: async () => {
        throw new Error("ECONNREFUSED");
      },
      dbPing: async () => true,
    });
    expect(res.statusCode).toBe(503);
    expect(res.body.status).toBe("degraded");
    expect(res.body.checks).toEqual({ redis: "degraded", database: "ok" });
  });

  it("deep check returns 503 degraded when DB ping returns false", async () => {
    const res = await runHealthCheck(true, {
      redisPing: async () => true,
      dbPing: async () => false,
    });
    expect(res.statusCode).toBe(503);
    expect(res.body.status).toBe("degraded");
    expect(res.body.checks).toEqual({ redis: "ok", database: "degraded" });
  });
});
