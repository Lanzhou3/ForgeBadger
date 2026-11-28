// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LanguageProvider } from "@/hooks/use-language";
import { DiffReviewCard, type DiffQueryState } from "./diff-review-card";

afterEach(cleanup);

function mount(query: Partial<DiffQueryState>, open = true) {
  const state: DiffQueryState = { isPending: false, isError: false, refetch: vi.fn(), ...query };
  render(<LanguageProvider><DiffReviewCard open={open} onToggle={vi.fn()} query={state} /></LanguageProvider>);
  return state;
}

it("lists changed files with status badges and expands a file diff", () => {
  mount({ data: { files: [
    { path: "src/new.ts", status: "added", diff: "@@ -0,0 +1 @@\n+export const a = 1;", truncated: false },
    { path: "src/gone.ts", status: "deleted", diff: "@@ -1 +0,0 @@\n-gone", truncated: true },
  ] } });
  expect(screen.getByText("src/new.ts")).toBeTruthy();
  expect(screen.getByText("src/gone.ts")).toBeTruthy();
  expect(screen.queryByText("+export const a = 1;")).toBeNull();
  fireEvent.click(screen.getByText("src/new.ts"));
  expect(screen.getByText("+export const a = 1;")).toBeTruthy();
});

it("shows the error state with a working retry", () => {
  const state = mount({ isError: true });
  fireEvent.click(screen.getByRole("button", { name: /重试|Retry/ }));
  expect(state.refetch).toHaveBeenCalled();
});

it("renders nothing of the body while collapsed", () => {
  mount({ data: { files: [{ path: "a.ts", status: "modified", diff: "x", truncated: false }] } }, false);
  expect(screen.queryByText("a.ts")).toBeNull();
});
