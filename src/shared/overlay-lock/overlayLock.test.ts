import { beforeEach, describe, expect, it } from "vitest";
import {
  acquireOverlayLock,
  getOverlayLockCount,
  resetOverlayLocksForTest,
} from "./index";

describe("overlay-lock", () => {
  beforeEach(() => {
    resetOverlayLocksForTest();
  });

  it("increments and decrements reference count across overlapping locks", () => {
    expect(getOverlayLockCount()).toBe(0);
    const releaseA = acquireOverlayLock("dialog");
    expect(getOverlayLockCount()).toBe(1);

    const releaseB = acquireOverlayLock("menu");
    expect(getOverlayLockCount()).toBe(2);

    // Releasing first lock keeps second lock active until released.
    releaseA();
    expect(getOverlayLockCount()).toBe(1);

    // Double release is idempotent and must not underflow or release B.
    releaseA();
    expect(getOverlayLockCount()).toBe(1);

    const releaseC = acquireOverlayLock("popover");
    expect(getOverlayLockCount()).toBe(2);

    releaseB();
    expect(getOverlayLockCount()).toBe(1);

    releaseC();
    expect(getOverlayLockCount()).toBe(0);
  });

  it("handles idempotent multiple release calls safely", () => {
    const release = acquireOverlayLock("command-palette");
    expect(getOverlayLockCount()).toBe(1);
    release();
    release();
    expect(getOverlayLockCount()).toBe(0);

    const nextRelease = acquireOverlayLock("after");
    expect(getOverlayLockCount()).toBe(1);
    nextRelease();
    expect(getOverlayLockCount()).toBe(0);
  });
});
