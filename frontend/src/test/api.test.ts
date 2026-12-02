import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetchJson } from "../lib/api";

describe("apiFetchJson caller cancellation", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does not start a request when the caller signal is already aborted", async () => {
    const caller = new AbortController();
    caller.abort();

    await expect(apiFetchJson("/test", { signal: caller.signal }))
      .rejects.toMatchObject({ name: "AbortError" });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a request when the caller aborts after it begins", async () => {
    fetchMock.mockImplementation((_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    );

    const caller = new AbortController();
    const request = apiFetchJson("/test", { signal: caller.signal });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    caller.abort();

    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves the existing timeout error message", async () => {
    fetchMock.mockImplementation((_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      }),
    );

    const request = apiFetchJson("/test");
    const rejection = expect(request).rejects.toThrow(
      "The request timed out. Please try again.",
    );

    await vi.advanceTimersByTimeAsync(15_000);
    await rejection;

    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns successful responses and cleans up the timeout and caller listener", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({ success: true }),
    } as unknown as Response);

    const caller = new AbortController();
    const removeListener = vi.spyOn(caller.signal, "removeEventListener");

    await expect(apiFetchJson("/test", { signal: caller.signal }))
      .resolves.toEqual({ success: true });

    expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });
});