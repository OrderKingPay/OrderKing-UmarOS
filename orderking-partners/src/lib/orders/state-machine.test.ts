import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertTransition,
  canTransition,
  isTerminal,
  MARKETPLACE_TRACK,
  RESTAURANT_NEXT,
  trackIndex,
} from "./state-machine.ts";

describe("partner order state machine", () => {
  it("restaurant happy path", () => {
    assert.equal(canTransition("PLACED", "ACCEPTED", "restaurant"), true);
    assert.equal(canTransition("ACCEPTED", "PREPARING", "restaurant"), true);
    assert.equal(canTransition("PREPARING", "READY", "restaurant"), true);
    assert.equal(RESTAURANT_NEXT.PLACED, "ACCEPTED");
  });

  it("blocks customer from accepting", () => {
    assert.equal(canTransition("PLACED", "ACCEPTED", "customer"), false);
  });

  it("rider completes delivery progression after READY", () => {
    const steps: Array<
      ["READY" | "RIDER_ASSIGNED" | "PICKED_UP" | "ON_THE_WAY", "RIDER_ASSIGNED" | "PICKED_UP" | "ON_THE_WAY" | "DELIVERED"]
    > = [
      ["READY", "RIDER_ASSIGNED"],
      ["RIDER_ASSIGNED", "PICKED_UP"],
      ["PICKED_UP", "ON_THE_WAY"],
      ["ON_THE_WAY", "DELIVERED"],
    ];
    for (const [from, to] of steps) {
      assertTransition(from, to, "rider");
    }
  });

  it("track + terminal helpers", () => {
    assert.equal(trackIndex("PLACED"), 0);
    assert.equal(trackIndex("DELIVERED"), MARKETPLACE_TRACK.length - 1);
    assert.equal(isTerminal("DELIVERED"), true);
    assert.equal(isTerminal("READY"), false);
  });

  it("supports autonomous dispatch pipeline (AUTO_ACCEPTED -> PREPARING -> READY -> RIDER_ASSIGNED -> ON_THE_WAY -> DELIVERED)", () => {
    assert.equal(canTransition("PLACED", "AUTO_ACCEPTED", "system"), true);
    assert.equal(canTransition("AUTO_ACCEPTED", "PREPARING", "system"), true);
    assert.equal(canTransition("AUTO_ACCEPTED", "PREPARING", "restaurant"), true);
    assert.equal(canTransition("PREPARING", "READY", "restaurant"), true);
    assert.equal(canTransition("READY", "RIDER_ASSIGNED", "system"), true);
    assert.equal(canTransition("RIDER_ASSIGNED", "PICKED_UP", "rider"), true);
    assert.equal(canTransition("PICKED_UP", "ON_THE_WAY", "rider"), true);
    assert.equal(canTransition("ON_THE_WAY", "DELIVERED", "rider"), true);
    assert.equal(trackIndex("AUTO_ACCEPTED"), 1);
    assert.equal(RESTAURANT_NEXT.AUTO_ACCEPTED, "PREPARING");
  });
});
