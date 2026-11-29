import { executeAgentAction } from "../../platform-commands/agent-actions.js";
import { z } from "zod";
import type { AgentTool } from "../tool-registry.js";

const registerInput = z.object({
  label: z.string().trim().min(1).max(200),
  /** Absolute local directory path (any OS). Validated as a real directory and root-guarded. */
  path: z.string().trim().min(1).max(1024),
}).strict();

/**
 * Owner-granted local roots for the read-only `machine_search` tool. Registering
 * a root is an operate-class action, approval-gated and audited like every other
 * platform write; the owner lists and revokes roots in Copilot settings.
 */
export function createMachineRootTools(): AgentTool[] {
  return [
    {
      name: "register_machine_root",
      description: "Register an existing local directory as a read-only search root. Once a root exists, machine_search, read_machine_file and machine_tree become available for it. Owner-approved.",
      risk: "operate",
      requiresApproval: true,
      riskClass: "medium",
      inputSchema: registerInput,
      async execute(input, context) {
        return executeAgentAction("register_machine_root", registerInput.parse(input), context);
      }
    }
  ];
}
