import { describe, expect, it } from "vitest";

import type { AcpSessionDetail } from "@/lib/acp-api";
import { buildComposerSelectors, filterAcpCommands, MAX_IMAGE_BYTES, readAcpImage } from "./acp-composer-model";

/** The shape pi-acp 0.0.35 publishes: thinking levels as modes AND as a thought_level config. */
function piDetail(): Pick<AcpSessionDetail, "modes" | "models" | "configOptions"> {
  const thinking = ["off", "minimal", "low", "medium", "high", "xhigh"].map((id) => ({ id, name: `Thinking: ${id}` }));
  return {
    modes: { currentId: "medium", available: thinking },
    models: {
      currentId: "aigw/glm-5.3",
      available: [
        { id: "aigw/glm-5.3", name: "aigw/glm-5.3" },
        { id: "aigw/kimi-k3", name: "aigw/kimi-k3" },
      ],
    },
    configOptions: [
      {
        id: "model",
        name: "Model",
        category: "model",
        currentValue: "aigw/glm-5.3",
        options: [
          { id: "aigw/glm-5.3", name: "aigw/glm-5.3" },
          { id: "aigw/kimi-k3", name: "aigw/kimi-k3" },
        ],
      },
      {
        id: "thought_level",
        name: "Thinking",
        category: "thought_level",
        currentValue: "medium",
        options: thinking.map((option) => ({ ...option, name: option.name })),
      },
    ],
  };
}

const actions = { onSetMode: () => undefined, onSetModel: () => undefined, onSetConfig: () => undefined };
const labels = { mode: "Mode", model: "Model" };

describe("buildComposerSelectors", () => {
  it("shows one thinking picker when the agent publishes thinking levels twice", () => {
    const selectors = buildComposerSelectors(piDetail(), labels, actions);
    expect(selectors.map((selector) => selector.key)).toEqual(["mode", "model"]);
    expect(selectors.map((selector) => selector.label)).toEqual(["Mode", "Model"]);
  });

  it("keeps a config option that offers choices no other picker has", () => {
    const detail = piDetail();
    const selectors = buildComposerSelectors(
      {
        ...detail,
        configOptions: [
          ...detail.configOptions,
          {
            id: "reasoning_summary",
            name: "Reasoning summary",
            category: "thought_level",
            currentValue: "auto",
            options: [
              { id: "auto", name: "Auto" },
              { id: "concise", name: "Concise" },
            ],
          },
        ],
      },
      labels,
      actions,
    );
    expect(selectors.map((selector) => selector.key)).toEqual(["mode", "model", "config:reasoning_summary"]);
  });

  it("drops config options whose category a dedicated picker already covers", () => {
    const selectors = buildComposerSelectors(
      {
        modes: { currentId: "ask", available: [{ id: "ask", name: "Ask" }, { id: "code", name: "Code" }] },
        models: null,
        configOptions: [
          {
            id: "mode",
            name: "Session mode",
            category: "mode",
            currentValue: "ask",
            options: [
              { id: "ask", name: "Ask" },
              { id: "code", name: "Code" },
            ],
          },
        ],
      },
      labels,
      actions,
    );
    expect(selectors.map((selector) => selector.key)).toEqual(["mode"]);
  });
});

describe("filterAcpCommands", () => {
  const commands = Array.from({ length: 33 }, (_, index) => ({ name: `cmd-${index}`, description: "" }));

  it("returns every match instead of truncating the palette", () => {
    expect(filterAcpCommands(commands, "").length).toBe(33);
    expect(filterAcpCommands(commands, "cmd-1").map((command) => command.name)).toEqual([
      "cmd-1",
      ...Array.from({ length: 10 }, (_, index) => `cmd-1${index}`),
    ]);
    expect(filterAcpCommands(commands, "skill:code-review")).toEqual([]);
  });
});

describe("readAcpImage", () => {
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

  it("turns a pasted file into bare base64", async () => {
    const file = new File([pngBytes], "shot.png", { type: "image/png" });
    const result = await readAcpImage(file);
    expect(result).toEqual({ image: { mimeType: "image/png", data: "iVBORw==" } });
  });

  it("rejects unsupported types and oversize files", async () => {
    expect(await readAcpImage(new File(["x"], "a.svg", { type: "image/svg+xml" }))).toEqual({ rejected: "type" });
    const big = new File([new Uint8Array(MAX_IMAGE_BYTES + 1)], "big.png", { type: "image/png" });
    expect(await readAcpImage(big)).toEqual({ rejected: "size" });
  });
});
