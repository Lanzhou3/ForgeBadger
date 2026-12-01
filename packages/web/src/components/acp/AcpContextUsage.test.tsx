// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AcpContextUsage } from "./AcpContextUsage";

vi.mock("@/hooks/use-language", () => ({
  useLanguage: () => ({ language: "en", t: (key: string) => key }),
}));

describe("AcpContextUsage", () => {
  afterEach(cleanup);

  it("stays out of the way when the agent never reports usage", () => {
    const { container } = render(<AcpContextUsage usage={null} turns={3} />);
    expect(container.firstChild).toBeNull();
    cleanup();
    const missingSize = render(<AcpContextUsage usage={{ used: 1200 }} turns={3} />);
    expect(missingSize.container.firstChild).toBeNull();
  });

  it("shows the consumed share with a full accessible name", () => {
    render(<AcpContextUsage usage={{ used: 55_732, size: 1_048_576, costAmount: 0, costCurrency: "USD" }} turns={7} />);
    const chip = screen.getByRole("button", { name: "Context usage 5% (55,732 / 1,048,576)" });
    expect(chip.textContent).toContain("5%");
  });

  it("opens a popover with tokens, cost and turns", () => {
    render(<AcpContextUsage usage={{ used: 900_000, size: 1_000_000, costAmount: 1.5, costCurrency: "USD" }} turns={12} />);
    fireEvent.click(screen.getByRole("button", { name: /Context usage 90%/ }));
    expect(screen.getByText("900,000 / 1,000,000")).toBeTruthy();
    expect(screen.getByText("1.50 USD")).toBeTruthy();
    expect(screen.getByText("12")).toBeTruthy();
    expect(screen.getByText("Context usage")).toBeTruthy();
  });

  it("omits the cost row when the agent reports no cost", () => {
    render(<AcpContextUsage usage={{ used: 100, size: 1_000 }} turns={1} />);
    fireEvent.click(screen.getByRole("button", { name: /Context usage 10%/ }));
    expect(screen.queryByText("Cost")).toBeNull();
    expect(screen.getByText("100 / 1,000")).toBeTruthy();
  });
});
