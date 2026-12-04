// MCP endpoint for AI apps. Public and read-only, so deploy without JWT checks:
//   supabase functions deploy warmintro-mcp --no-verify-jwt
// URL to add in Claude / ChatGPT / MCP Inspector:
//   https://<project-ref>.supabase.co/functions/v1/warmintro-mcp
import { createClient } from "npm:@supabase/supabase-js@2";
import { handleMcp, type PublicJob } from "../_shared/mcp.ts";

// Service role because jobs are only readable by signed-in users under RLS. The queries
// below re-apply the feed rules themselves: active posts at approved companies only.
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// Never select referrer_id or anything from profiles.
const LIST_COLS = "id, title, team, location, exp_min, exp_max, work_mode, skills, salary_range, " +
  "last_confirmed_at, companies!inner(name, status)";
const DETAIL_COLS = LIST_COLS + ", description, official_url, job_ref";

type Row = Omit<PublicJob, "company"> & { companies: { name: string } };
const toJob = ({ companies, ...r }: Row): PublicJob => ({ ...r, company: companies.name });

// Characters that would break PostgREST's or() filter syntax or act as wildcards.
const clean = (s: string) => s.replace(/[,()"'\\%*:]/g, " ").trim();

Deno.serve((req) =>
  handleMcp(req, {
    log: (msg, extra) => console.error(msg, extra ?? ""),

    async searchJobs({ query, location, workMode, experienceYears, limit }) {
      let q = admin.from("jobs").select(LIST_COLS)
        .eq("status", "active")
        .eq("companies.status", "approved");
      const term = query && clean(query);
      if (term) {
        q = q.or(`title.ilike.%${term}%,team.ilike.%${term}%,description.ilike.%${term}%`);
      }
      const loc = location && clean(location);
      if (loc) q = q.ilike("location", `%${loc}%`);
      if (workMode) q = q.eq("work_mode", workMode);
      if (experienceYears !== undefined) q = q.lte("exp_min", experienceYears).gte("exp_max", experienceYears);
      const { data, error } = await q.order("last_confirmed_at", { ascending: false }).limit(limit);
      if (error) throw error;
      let jobs = (data as unknown as Row[]).map(toJob);
      // Company names live in another table, so match them here (cheap at this size).
      if (term && jobs.length < limit) {
        const { data: byCompany, error: e2 } = await admin.from("jobs").select(LIST_COLS)
          .eq("status", "active").eq("companies.status", "approved")
          .ilike("companies.name", `%${term}%`)
          .order("last_confirmed_at", { ascending: false }).limit(limit);
        if (e2) throw e2;
        const seen = new Set(jobs.map((j) => j.id));
        let extra = (byCompany as unknown as Row[]).map(toJob).filter((j) => !seen.has(j.id));
        if (loc) extra = extra.filter((j) => j.location.toLowerCase().includes(loc.toLowerCase()));
        if (workMode) extra = extra.filter((j) => j.work_mode === workMode);
        if (experienceYears !== undefined) {
          extra = extra.filter((j) => j.exp_min <= experienceYears && j.exp_max >= experienceYears);
        }
        jobs = [...jobs, ...extra].slice(0, limit);
      }
      return jobs;
    },

    async getJob(id) {
      const { data, error } = await admin.from("jobs").select(DETAIL_COLS)
        .eq("id", id).eq("status", "active").eq("companies.status", "approved")
        .maybeSingle();
      if (error) throw error;
      return data ? toJob(data as unknown as Row) : null;
    },
  })
);
