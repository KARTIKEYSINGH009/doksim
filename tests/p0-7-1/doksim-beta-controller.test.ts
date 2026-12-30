import { describe, expect, it } from "vitest";
import { deriveBetaUiFlags, type BetaStatusPayload } from "@/hooks/useBetaController";

describe("P0.7.1 DoksimApp Beta State Machine", () => {
  it("1. gate OFF never blocks and never opens onboarding (zero flash)", () => {
    const s: BetaStatusPayload = {
      gateEnabled: false,
      member: true,
      source: "gate_off",
      onboarded: true,
      cohortFull: false,
    };
    expect(deriveBetaUiFlags(s)).toEqual({ shouldBlock: false, shouldOnboard: false });
  });

  it("2. active onboarded member sees no gate or onboarding sheet", () => {
    const s: BetaStatusPayload = {
      gateEnabled: true,
      member: true,
      source: "member",
      onboarded: true,
      cohortFull: false,
    };
    expect(deriveBetaUiFlags(s)).toEqual({ shouldBlock: false, shouldOnboard: false });
  });

  it("3. blocked non-member triggers BetaGateSheet immediately", () => {
    const s: BetaStatusPayload = {
      gateEnabled: true,
      member: false,
      source: "blocked",
      onboarded: false,
      cohortFull: false,
    };
    expect(deriveBetaUiFlags(s)).toEqual({ shouldBlock: true, shouldOnboard: false });
  });

  it("4. newly redeemed or allowlisted member with onboarded=false opens BetaOnboardingSheet", () => {
    const s: BetaStatusPayload = {
      gateEnabled: true,
      member: true,
      source: "allowlist",
      onboarded: false,
      cohortFull: false,
    };
    expect(deriveBetaUiFlags(s)).toEqual({ shouldBlock: false, shouldOnboard: true });
  });

  it("5. admin bypasses both BetaGateSheet and BetaOnboardingSheet", () => {
    const s: BetaStatusPayload = {
      gateEnabled: true,
      member: true,
      source: "admin",
      onboarded: false,
      cohortFull: false,
    };
    expect(deriveBetaUiFlags(s)).toEqual({ shouldBlock: false, shouldOnboard: false });
  });

  it("6. guest (unauthenticated) does not prematurely open BetaGateSheet before Google sign-in", () => {
    const s: BetaStatusPayload = {
      gateEnabled: true,
      member: false,
      source: "guest",
      onboarded: false,
      cohortFull: true,
    };
    expect(deriveBetaUiFlags(s)).toEqual({ shouldBlock: false, shouldOnboard: false });
  });
});
