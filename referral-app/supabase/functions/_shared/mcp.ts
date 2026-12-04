// WarmIntro MCP server: lets AI apps (Claude, ChatGPT, Cursor...) search WarmIntro openings.
// Model Context Protocol over Streamable HTTP, stateless: every request is one JSON-RPC
// message POSTed to the function, answered with one JSON body. No sessions, no SSE stream.
// Read-only and public: it shows only active posts at approved companies and never returns
// anything about the referrer (no id, name or email). Applying still happens in the app.

export type WorkMode = "onsite" | "hybrid" | "remote";

/** What an opening looks like to an AI. Deliberately has no referrer fields. */
export interface PublicJob {
  id: string;
  title: string;
  team: string | null;
  company: string;
  location: string;
  exp_min: number;
  exp_max: number;
  work_mode: WorkMode;
  skills: string[];
  salary_range: string | null;
  last_confirmed_at: string;
  description?: string | null;   // only filled by getJob
  official_url?: string | null;
  job_ref?: string | null;
}

export interface JobSearch {
  query?: string;
  location?: string;
  workMode?: WorkMode;
  experienceYears?: number;
  limit: number;
}

export interface McpDeps {
  searchJobs(s: JobSearch): Promise<PublicJob[]>;
  getJob(id: string): Promise<PublicJob | null>;
  log(msg: string, extra?: unknown): void;
}

export const PLAY_URL = "https://play.google.com/store/apps/details?id=com.oamsapps.warmintro";
const SERVER_INFO = { name: "warmintro", title: "WarmIntro – Job Referrals", version: "0.1.0" };
// Newest first; we answer with the client's version if we know it, else our newest.
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------- Tools (the descriptions are what the AI reads to decide when to call them) ----------

export const TOOLS = [
  {
    name: "search_openings",
    title: "Search WarmIntro openings",
    description:
      "Search job openings on WarmIntro, posted by verified employees of the hiring company " +
      "who will refer the applicant internally (not recruiters). Mostly IT/tech roles in India. " +
      "Use when the user wants jobs, openings or an employee referral for a role or company. " +
      "Results are the newest first; call get_opening for the full description.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Role, skill, team or company, e.g. 'Android' or 'Kotlin'" },
        location: { type: "string", description: "City, e.g. 'Chennai'. Leave out for anywhere." },
        work_mode: { type: "string", enum: ["onsite", "hybrid", "remote"] },
        experience_years: {
          type: "integer", minimum: 0, maximum: 50,
          description: "The job seeker's years of experience; returns roles that accept it",
        },
        limit: { type: "integer", minimum: 1, maximum: 25, description: "Default 10" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_opening",
    title: "Get a WarmIntro opening",
    description:
      "Full details of one WarmIntro opening by its id from search_openings: description, " +
      "skills, salary range if given, and how to apply for the referral (in the WarmIntro app).",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Opening id from search_openings" } },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

// ---------- Formatting ----------

function summary(j: PublicJob): string {
  const team = j.team ? ` (${j.team})` : "";
  const skills = j.skills.length ? ` · skills: ${j.skills.join(", ")}` : "";
  const salary = j.salary_range ? ` · ${j.salary_range}` : "";
  return `- ${j.title}${team} at ${j.company} · ${j.location}, ${j.work_mode} · ` +
    `${j.exp_min}–${j.exp_max} yrs${salary}${skills}\n  id: ${j.id}`;
}

function detail(j: PublicJob): string {
  const lines = [
    `${j.title}${j.team ? ` (${j.team})` : ""} at ${j.company}`,
    `Location: ${j.location} (${j.work_mode})`,
    `Experience: ${j.exp_min}–${j.exp_max} years`,
  ];
  if (j.salary_range) lines.push(`Salary: ${j.salary_range}`);
  if (j.skills.length) lines.push(`Skills: ${j.skills.join(", ")}`);
  if (j.official_url) lines.push(`Official posting: ${j.official_url}`);
  else if (j.job_ref) lines.push(`Job reference: ${j.job_ref}`);
  lines.push(`Last confirmed open: ${j.last_confirmed_at.slice(0, 10)}`);
  if (j.description) lines.push("", j.description);
  lines.push(
    "",
    "Posted by a verified employee of this company. To ask them for a referral, open WarmIntro " +
      `(Android), sign in with Google and apply to this opening: ${PLAY_URL}`,
  );
  return lines.join("\n");
}

// ---------- Tool calls ----------

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
const text = (t: string, isError = false): ToolResult =>
  ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });

function str(v: unknown, max = 100): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim().slice(0, max);
  return s || undefined;
}

async function callTool(name: string, args: Record<string, unknown>, deps: McpDeps): Promise<ToolResult | null> {
  if (name === "search_openings") {
    const workMode = ["onsite", "hybrid", "remote"].includes(args.work_mode as string)
      ? args.work_mode as WorkMode : undefined;
    const exp = Number.isInteger(args.experience_years) ? Math.min(Math.max(args.experience_years as number, 0), 50) : undefined;
    const limit = Number.isInteger(args.limit) ? Math.min(Math.max(args.limit as number, 1), 25) : 10;
    const jobs = await deps.searchJobs({
      query: str(args.query), location: str(args.location), workMode, experienceYears: exp, limit,
    });
    if (!jobs.length) {
      return text("No open WarmIntro openings match that search right now. New posts come in from " +
        `verified employees; the user can get alerts for matching roles in the app: ${PLAY_URL}`);
    }
    return text(`${jobs.length} WarmIntro opening(s), newest first:\n${jobs.map(summary).join("\n")}`);
  }
  if (name === "get_opening") {
    const id = str(args.id, 64);
    if (!id || !UUID.test(id)) return text("That isn't a WarmIntro opening id. Use an id from search_openings.", true);
    const job = await deps.getJob(id);
    return job ? text(detail(job)) : text("That opening isn't open any more (closed, hidden or not found).", true);
  }
  return null;
}

// ---------- JSON-RPC / HTTP ----------

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}
const rpcError = (id: unknown, code: number, message: string) =>
  ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

export async function handleMcp(req: Request, deps: McpDeps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  // Stateless server: no server-to-client stream (GET) and no sessions to end (DELETE).
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { ...CORS, Allow: "POST" } });

  let msg: { jsonrpc?: string; id?: unknown; method?: unknown; params?: Record<string, unknown> };
  try {
    msg = await req.json();
  } catch {
    return json(rpcError(null, -32700, "Parse error"), 400);
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return json(rpcError(null, -32600, "Invalid Request"), 400);
  }

  // Notifications (no id), e.g. notifications/initialized: accept, nothing to answer.
  if (msg.id === undefined) return new Response(null, { status: 202, headers: CORS });
  const { id, method } = msg;
  const params = msg.params ?? {};

  try {
    switch (method) {
      case "initialize": {
        const asked = params.protocolVersion as string;
        return json({
          jsonrpc: "2.0", id,
          result: {
            protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER_INFO,
            instructions:
              "WarmIntro lists job openings posted by verified employees who refer applicants at their " +
              "own company. Search with search_openings, then get_opening for details. Applying happens " +
              "in the WarmIntro Android app.",
          },
        });
      }
      case "ping":
        return json({ jsonrpc: "2.0", id, result: {} });
      case "tools/list":
        return json({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      case "tools/call": {
        const name = params.name as string;
        const args = (params.arguments && typeof params.arguments === "object") ? params.arguments as Record<string, unknown> : {};
        const result = await callTool(name, args, deps);
        return json(result ? { jsonrpc: "2.0", id, result } : rpcError(id, -32602, `Unknown tool: ${name}`));
      }
      default:
        return json(rpcError(id, -32601, `Method not found: ${method}`));
    }
  } catch (e) {
    deps.log("mcp error", e);
    // A failed tool call is reported to the model as a tool error, not a protocol error.
    if (method === "tools/call") return json({ jsonrpc: "2.0", id, result: text("WarmIntro is unavailable right now. Try again shortly.", true) });
    return json(rpcError(id, -32603, "Internal error"), 500);
  }
}
