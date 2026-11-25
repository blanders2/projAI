import { describe, expect, it } from "vitest";
import { acpControls, readState } from "../src/acpControls.ts";

describe("ACP model and mode pickers", () => {
  it("uses session modes and the model config option (flat or grouped)", () => {
    const state = readState(
      { modes: null, configOptions: null },
      {
        modes: { currentModeId: "ask", availableModes: [{ id: "ask", name: "Ask" }, { id: "code", name: "Code", description: "Writes code" }] },
        configOptions: [
          {
            id: "model",
            name: "Model",
            category: "model",
            type: "select",
            currentValue: "b",
            options: [{ group: "fast", name: "Fast", options: [{ value: "a", name: "Model A" }] }, { value: "b", name: "Model B", description: "Smart" }],
          },
        ],
      },
    );
    expect(acpControls(state)).toEqual({
      models: [
        { id: "a", name: "Model A", description: null },
        { id: "b", name: "Model B", description: "Smart" },
      ],
      model: "b",
      modes: [
        { id: "ask", name: "Ask", description: null },
        { id: "code", name: "Code", description: "Writes code" },
      ],
      mode: "ask",
    });
  });
  it("falls back to a mode config option, and reports nothing when there's nothing to pick", () => {
    const s = readState({ modes: null, configOptions: null }, { configOptions: [{ id: "m", category: "mode", type: "select", currentValue: "x", options: [{ value: "x", name: "X" }] }] });
    expect(acpControls(s)).toMatchObject({ models: [], model: null, mode: "x", modes: [{ id: "x" }] });
    expect(acpControls({ modes: null, configOptions: null })).toBeNull();
  });

  it("offers a thought_level config option as the effort picker", () => {
    const s = readState(
      { modes: null, configOptions: null },
      { configOptions: [{ id: "think", category: "thought_level", type: "select", currentValue: "med", options: [{ value: "low", name: "Low" }, { value: "med", name: "Medium" }] }] },
    );
    expect(acpControls(s)).toMatchObject({ models: [], modes: [], effort: "med", efforts: [{ id: "low", name: "Low" }, { id: "med" }] });
  });
});
