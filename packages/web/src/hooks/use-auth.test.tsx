// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAuth } from "@/hooks/use-auth";
import { GatewayApiError } from "@/lib/api";

const { getMeMock, getAuthBootstrapStatusMock, bootstrapLocalSessionMock } = vi.hoisted(() => ({
  getMeMock: vi.fn(),
  getAuthBootstrapStatusMock: vi.fn(),
  bootstrapLocalSessionMock: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    getMe: getMeMock,
    getAuthBootstrapStatus: getAuthBootstrapStatusMock,
    bootstrapLocalSession: bootstrapLocalSessionMock,
  };
});

const cachedUser = {
  id: "user-1",
  email: "user@example.com",
  role: "admin",
  status: "active",
};

function wrapper({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }));
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe("useAuth session validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    localStorage.setItem("forgebadger.token", "session-token");
    localStorage.setItem("forgebadger.user", JSON.stringify(cachedUser));
  });

  it("keeps the cached session when Gateway validation fails transiently", async () => {
    getMeMock.mockRejectedValue(new Error("Gateway temporarily unavailable"));

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => expect(result.current.isFetching).toBe(false));

    expect(result.current.user).toEqual(cachedUser);
    expect(localStorage.getItem("forgebadger.token")).toBe("session-token");
    expect(localStorage.getItem("forgebadger.user")).toBe(JSON.stringify(cachedUser));
  });

  it("clears the cached session when Gateway explicitly rejects authentication", async () => {
    getMeMock.mockRejectedValue(new GatewayApiError("Unauthorized", 401));

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => expect(result.current.isFetching).toBe(false));

    expect(result.current.user).toBeNull();
    expect(localStorage.getItem("forgebadger.token")).toBeNull();
    expect(localStorage.getItem("forgebadger.user")).toBeNull();
  });

  it("renders the cached user immediately while server validation is in flight", async () => {
    let resolveValidation: (value: { code: number; data: typeof cachedUser }) => void = () => undefined;
    getMeMock.mockImplementation(
      () => new Promise((resolve) => { resolveValidation = resolve; })
    );

    const { result } = renderHook(() => useAuth(), { wrapper });

    // No loading gate: the cached user is available on the first render.
    expect(result.current.isLoading).toBe(false);
    expect(result.current.user).toEqual(cachedUser);
    expect(result.current.isFetching).toBe(true);

    resolveValidation({ code: 0, data: { ...cachedUser, email: "fresh@example.com" } });
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(result.current.user?.email).toBe("fresh@example.com");
  });

  it("leaves public auth pages anonymous and bootstraps when entering a protected page", async () => {
    localStorage.clear();
    sessionStorage.clear();
    getAuthBootstrapStatusMock.mockResolvedValue({ code: 0, data: { localSingleUser: true } });
    bootstrapLocalSessionMock.mockResolvedValue({
      code: 0,
      data: { token: "local-jwt", user: cachedUser, bootstrapped: true },
    });

    const { result, rerender } = renderHook(
      ({ autoBootstrap }) => useAuth({ autoBootstrap }),
      { wrapper, initialProps: { autoBootstrap: false } }
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(getAuthBootstrapStatusMock).not.toHaveBeenCalled();
    expect(bootstrapLocalSessionMock).not.toHaveBeenCalled();
    expect(localStorage.getItem("forgebadger.token")).toBeNull();
    rerender({ autoBootstrap: true });

    await waitFor(() => expect(result.current.user).toEqual(cachedUser));
    expect(localStorage.getItem("forgebadger.token")).toBe("local-jwt");
    await act(() => result.current.logout());
    await waitFor(() => expect(result.current.user).toBeNull());
    expect(bootstrapLocalSessionMock).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("forgebadger.token")).toBeNull();
  });

  it("skips auto-bootstrap after explicit logout in this browser session", async () => {
    localStorage.clear();
    sessionStorage.setItem("forgebadger.local-logout", "1");

    const { result } = renderHook(() => useAuth({ autoBootstrap: true }), { wrapper });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.user).toBeNull();
    expect(getAuthBootstrapStatusMock).not.toHaveBeenCalled();
    sessionStorage.clear();
  });
});
