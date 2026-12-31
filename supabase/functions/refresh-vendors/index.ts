// Starts the "Refresh rose data" GitHub Action on demand: the same refresh that runs every night
// (prices, stock, and product pages for new roses).
//
//   GET   latest run of the workflow: { run: { status, conclusion, created_at, updated_at, event, url } | null }
//   POST  start a run; 409 if one is already queued or running
//
// Only signed-in Rose Manager users may call it. The GitHub token never leaves this function.
// Secrets (supabase secrets set ...):
//   GH_REFRESH_TOKEN  fine-grained token with "Actions: Read and write" on the repo
//   GH_REPO           optional, defaults to tammypearson37/rose-manager
import { createClient } from "npm:@supabase/supabase-js@2";

const REPO = Deno.env.get("GH_REPO") ?? "tammypearson37/rose-manager";
const WORKFLOW = "refresh.yml";
const BRANCH = "main";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// A failure we can explain to the person who clicked "Refresh now".
class RefreshError extends Error {
  constructor(message: string, readonly status = 502) { super(message); }
}

/** Call the workflow's GitHub API and turn the common failures into plain messages. */
async function github(path: string, init: RequestInit = {}) {
  const token = Deno.env.get("GH_REFRESH_TOKEN");
  if (!token) throw new RefreshError("The GitHub token isn't set up yet. Store it in Supabase as GH_REFRESH_TOKEN.", 503);
  let res: Response;
  try {
    res = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}${path}`, {
      ...init,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "rose-manager-refresh",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
    });
  } catch (e) {
    console.error(e);
    throw new RefreshError("Couldn't reach GitHub. Try again in a few minutes.");
  }
  if (res.ok) return res;

  console.error(`GitHub ${res.status} on ${path}: ${await res.text()}`);
  if (res.status === 401)
    throw new RefreshError("GitHub didn't accept the token. It may have expired, been revoked or been copied wrong.");
  if (res.status === 403 || res.status === 429) {
    if (res.headers.get("x-ratelimit-remaining") === "0" || res.status === 429)
      throw new RefreshError("GitHub is limiting requests right now. Try again in a few minutes.");
    throw new RefreshError("The GitHub token isn't allowed to run workflows. Give it Actions: Read and write.");
  }
  if (res.status === 404)
    throw new RefreshError(`The GitHub token can't see ${REPO}. Give it access to that repository.`);
  if (res.status === 422)
    throw new RefreshError(`GitHub wouldn't start ${WORKFLOW} on ${BRANCH}. Check that the workflow still allows manual runs.`);
  throw new RefreshError(`GitHub answered with an error (${res.status}). Try again in a few minutes.`);
}

async function latestRun() {
  const r = (await (await github(`/runs?per_page=1`)).json()).workflow_runs?.[0];
  return r
    ? { status: r.status, conclusion: r.conclusion, created_at: r.created_at, updated_at: r.updated_at,
        event: r.event, url: r.html_url }
    : null;
}

const running = (run: { status: string } | null) => !!run && run.status !== "completed";

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  // The anon key is a valid JWT too, so check for a real signed-in user.
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return json({ error: "Sign in to refresh the vendor list." }, 401);

  try {
    if (req.method === "GET") return json({ run: await latestRun() });
    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

    const before = await latestRun();
    if (running(before)) return json({ error: "A refresh is already running.", run: before }, 409);

    await github(`/dispatches`, {
      method: "POST",
      body: JSON.stringify({ ref: BRANCH, inputs: { details: "new" } }),
    });
    console.log(`refresh started by ${user.email}`);
    return json({ started: true }, 202);
  } catch (e) {
    if (e instanceof RefreshError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: "Something went wrong starting the refresh. Try again in a few minutes." }, 500);
  }
});
