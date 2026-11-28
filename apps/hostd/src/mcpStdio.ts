import { z } from "zod";
import { callBridge } from "./bridge.ts";
import { MCP_SERVER, TOOLS } from "./tools.ts";

/**
 * `hostd mcp`: the MCP server of projAI's Claude plugin (stdio, newline-delimited JSON-RPC). Claude Code starts it in
 * every session on this computer; it offers the projAI tools only in folders of projAI projects, and passes each
 * call through the bridge to the running hostd, which asks the hub.
 */

type Msg = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

export function runMcpServer(version: string) {
  const cwd = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  let inProject: Promise<boolean> | null = null;
  const scope = () =>
    (inProject ??= callBridge("scope", { cwd }, 5000).then(
      (r) => (r as { inProject?: boolean }).inProject === true,
      () => false,
    ));
  const send = (msg: Record<string, unknown>) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  const text = (t: string, isError: boolean) => ({ content: [{ type: "text", text: t }], isError });

  const handle = async (m: Msg): Promise<unknown> => {
    switch (m.method) {
      case "initialize":
        void scope();
        return {
          protocolVersion: typeof m.params?.protocolVersion === "string" ? m.params.protocolVersion : "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: MCP_SERVER, version },
        };
      case "ping":
        return {};
      case "tools/list":
        return {
          tools: (await scope())
            ? TOOLS.map((t) => ({
                name: t.name,
                description: t.description,
                inputSchema: z.toJSONSchema(t.schema),
                annotations: { readOnlyHint: t.readOnly },
              }))
            : [],
        };
      case "tools/call": {
        const name = String(m.params?.name ?? "");
        const def = TOOLS.find((t) => t.name === name);
        if (!def) return text(`projAI has no tool "${name}"`, true);
        const input = def.schema.safeParse(m.params?.arguments ?? {});
        if (!input.success) return text(`Invalid input: ${input.error.message}`, true);
        try {
          const r = (await callBridge("tool", { cwd, kind: def.kind, tool: def.name, input: input.data }, 670_000)) as { text: string; isError: boolean };
          return text(r.text, r.isError);
        } catch (err) {
          return text(`projAI could not do that: ${err instanceof Error ? err.message : String(err)}`, true);
        }
      }
      default:
        throw Object.assign(new Error(`Method not found: ${m.method}`), { code: -32601 });
    }
  };

  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let m: Msg;
      try {
        m = JSON.parse(line) as Msg;
      } catch {
        send({ id: null, error: { code: -32700, message: "Parse error" } });
        continue;
      }
      // Notifications (no id) need no answer.
      if (m.id === undefined || m.id === null) continue;
      handle(m).then(
        (result) => send({ id: m.id, result }),
        (err: Error & { code?: number }) => send({ id: m.id, error: { code: err.code ?? -32603, message: err.message } }),
      );
    }
  });
  process.stdin.on("end", () => process.exit(0));
}
