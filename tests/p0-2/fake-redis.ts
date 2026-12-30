import type { RedisLike } from "@/lib/redis";
import { ATOMIC_CONSUME_LUA, ATOMIC_REFUND_LUA } from "@/lib/ratelimit/limiter";

/**
 * Deterministic in-memory Redis fake for Vitest 2 (zero network calls to Upstash).
 * Implements get/set/del plus the exact atomic Lua consume & refund contracts.
 */
export class FakeRedis implements RedisLike {
  public store = new Map<string, string>();
  public ttls = new Map<string, number>();
  public getCalls = 0;
  public evalCalls = 0;
  public shouldThrow = false;

  private checkThrow() {
    if (this.shouldThrow) {
      throw new Error("Simulated Upstash Redis network failure");
    }
  }

  async get<T = string | null>(key: string): Promise<T | null> {
    this.checkThrow();
    this.getCalls += 1;
    const val = this.store.get(key);
    return (val !== undefined ? val : null) as T | null;
  }

  async set(key: string, value: string | number, opts?: { ex?: number }): Promise<string> {
    this.checkThrow();
    this.store.set(key, String(value));
    if (opts?.ex) this.ttls.set(key, opts.ex);
    return "OK";
  }

  async del(...keys: string[]): Promise<number> {
    this.checkThrow();
    let count = 0;
    for (const k of keys) {
      if (this.store.delete(k)) count += 1;
      this.ttls.delete(k);
    }
    return count;
  }

  async incr(key: string): Promise<number> {
    this.checkThrow();
    const next = Number(this.store.get(key) ?? "0") + 1;
    this.store.set(key, String(next));
    return next;
  }

  async incrby(key: string, amount: number): Promise<number> {
    this.checkThrow();
    const next = Number(this.store.get(key) ?? "0") + amount;
    this.store.set(key, String(next));
    return next;
  }

  async expire(key: string, seconds: number): Promise<number> {
    this.checkThrow();
    if (!this.store.has(key)) return 0;
    this.ttls.set(key, seconds);
    return 1;
  }

  async eval<T = unknown>(
    script: string,
    keys: string[],
    args: (string | number)[]
  ): Promise<T> {
    this.checkThrow();
    this.evalCalls += 1;

    if (script === ATOMIC_CONSUME_LUA) {
      const [killGlobal, killFeature, globalKey, userKey, ipKey, burstKey] = keys;
      const [cost, globalLim, userLim, ipLim, burstLim, dailyTtl, burstTtl] = args.map(Number);

      if (this.store.get(killGlobal!) === "1") {
        return ["KILL_GLOBAL", 0, userLim] as unknown as T;
      }
      if (this.store.get(killFeature!) === "1") {
        return ["KILL_FEATURE", 0, userLim] as unknown as T;
      }

      const gCur = Number(this.store.get(globalKey!) ?? "0");
      const uCur = Number(this.store.get(userKey!) ?? "0");
      const ipCur = Number(this.store.get(ipKey!) ?? "0");
      const bCur = Number(this.store.get(burstKey!) ?? "0");

      if (gCur + cost > globalLim) {
        return ["LIMIT_GLOBAL", Math.max(0, userLim - uCur), userLim] as unknown as T;
      }
      if (uCur + cost > userLim) {
        return ["LIMIT_USER", Math.max(0, userLim - uCur), userLim] as unknown as T;
      }
      if (ipCur + cost > ipLim) {
        return ["LIMIT_IP", Math.max(0, userLim - uCur), userLim] as unknown as T;
      }
      if (burstLim > 0 && bCur + cost > burstLim) {
        return ["LIMIT_BURST", Math.max(0, userLim - uCur), userLim] as unknown as T;
      }

      this.store.set(globalKey!, String(gCur + cost));
      this.ttls.set(globalKey!, dailyTtl);
      this.store.set(userKey!, String(uCur + cost));
      this.ttls.set(userKey!, dailyTtl);
      this.store.set(ipKey!, String(ipCur + cost));
      this.ttls.set(ipKey!, dailyTtl);
      if (burstLim > 0) {
        this.store.set(burstKey!, String(bCur + cost));
        this.ttls.set(burstKey!, burstTtl);
      }

      return ["OK", Math.max(0, userLim - (uCur + cost)), userLim] as unknown as T;
    }

    if (script === ATOMIC_REFUND_LUA) {
      const cost = Number(args[0]);
      for (const k of keys) {
        const cur = Number(this.store.get(k) ?? "0");
        if (cur > 0) {
          this.store.set(k, String(Math.max(0, cur - cost)));
        }
      }
      return 1 as unknown as T;
    }

    throw new Error("Unsupported Lua script in FakeRedis");
  }
}
