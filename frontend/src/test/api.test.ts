 fix/65-pre-aborted-api-signal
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

import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, apiFetchJson } from "../lib/api";

const TIMEOUT_MESSAGE = "The request timed out. Please try again.";
const TIMEOUT_MS = 15_000;

function createResponse(
  signal: AbortSignal | undefined,
  options: { ok?: boolean; status?: number } = {},
): Response {
  return {
    ok: options.ok ?? true,
    status: options.status ?? 200,
    headers: new Headers({ "content-type": "application/json" }),
    json: vi.fn(() => new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }

      signal?.addEventListener(
        "abort",
        () => reject(new DOMException("Aborted", "AbortError")),
        { once: true },
      );
    })),
  } as unknown as Response;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("apiFetchJson request lifecycle", () => {
  it("times out while reading a successful JSON body", async () => {
    vi.useFakeTimers();

    let signal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal as AbortSignal;
      return createResponse(signal);
    }));

    const request = apiFetchJson("/api/test");
    const rejection = expect(request).rejects.toThrow(TIMEOUT_MESSAGE);
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);

    await rejection;
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("times out while reading an error response body", async () => {
    vi.useFakeTimers();

    let signal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal as AbortSignal;
      return createResponse(signal, { ok: false, status: 500 });
    }));

    const request = apiFetchJson("/api/test");
    const rejection = expect(request).rejects.toThrow(TIMEOUT_MESSAGE);
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);

    await rejection;
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("supports caller cancellation while reading a successful body", async () => {
    const caller = new AbortController();
    const removeAbortListener = vi.spyOn(caller.signal, "removeEventListener");
    let signal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal as AbortSignal;
      return createResponse(signal);
    }));

    const request = apiFetchJson("/api/test", { signal: caller.signal });
    await Promise.resolve();
    caller.abort();

    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(signal?.aborted).toBe(true);
    expect(removeAbortListener).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("supports caller cancellation while reading an error body", async () => {
    const caller = new AbortController();
    const removeAbortListener = vi.spyOn(caller.signal, "removeEventListener");
    let signal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal as AbortSignal;
      return createResponse(signal, { ok: false, status: 503 });
    }));

    const request = apiFetchJson("/api/test", { signal: caller.signal });
    await Promise.resolve();
    caller.abort();

    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(signal?.aborted).toBe(true);
    expect(removeAbortListener).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("preserves API error status and cleans up after an error response", async () => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const removeAbortListener = vi.spyOn(caller.signal, "removeEventListener");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "Service unavailable" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
    ));

    await expect(apiFetchJson("/api/test", { signal: caller.signal })).rejects.toMatchObject({
      name: "ApiError",
      message: "Service unavailable",
      status: 503,
    } satisfies Partial<ApiError>);
    expect(vi.getTimerCount()).toBe(0);
    expect(removeAbortListener).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("returns normally when JSON body consumption completes and cleans up", async () => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const removeAbortListener = vi.spyOn(caller.signal, "removeEventListener");
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      json: vi.fn().mockResolvedValue({ success: true }),
    } as unknown as Response)));

    await expect(apiFetchJson("/api/test", { signal: caller.signal })).resolves.toEqual({
      success: true,
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(removeAbortListener).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("preserves HTTP 204 behavior without reading a body", async () => {
    vi.useFakeTimers();
    const json = vi.fn();
    const caller = new AbortController();
    const removeAbortListener = vi.spyOn(caller.signal, "removeEventListener");
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      status: 204,
      headers: new Headers(),
      json,
    } as unknown as Response)));

    await expect(apiFetchJson("/api/test", { signal: caller.signal })).resolves.toBeUndefined();
    expect(json).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(removeAbortListener).toHaveBeenCalledWith("abort", expect.any(Function));
  });
});

