import { supabase, getUser, renderNav, signinForm, toast, esc, CARE_KINDS, today, fmtDate } from "./app.js";

const $ = id => document.getElementById(id);
const kindOf = k => CARE_KINDS.find(x => x[0] === k) || CARE_KINDS[CARE_KINDS.length - 1];
const state = { user: null, tasks: [], log: [], lastDone: {}, plants: [], beds: [] };

renderNav("care");
init();

// ------------------------------------------------------------------ dates

const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parse = s => new Date(s + "T12:00:00");
const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);   // b - a
const mmdd = s => s ? s.slice(5) : null;                                     // '2027-03-15' -> '03-15'
const onYear = (y, md) => `${y}-${md}`;
const addYears = (s, n) => onYear(+s.slice(0, 4) + n, s.slice(5));
const short = s => fmtDate(s, { month: "short", day: "numeric" });

/** Start and end of the yearly window that begins on `start` (end may fall in the next year). */
function windowRange(start, task) {
  const y = +start.slice(0, 4);
  const end = onYear(task.window_end < task.window_start ? y + 1 : y, task.window_end || task.window_start);
  return [start, end];
}

/** next_due for a yearly window: the current window if we're in it, else the next one. */
function nextWindow(ws, we, now = today()) {
  const t = { window_start: ws, window_end: we };
  const y = +now.slice(0, 4);
  for (const start of [onYear(y - 1, ws), onYear(y, ws), onYear(y + 1, ws)]) {
    const [, end] = windowRange(start, t);
    if (now <= end) return start;
  }
  return onYear(y + 1, ws);
}

// ------------------------------------------------------------------ startup

async function init() {
  state.user = await getUser();
  supabase.auth.onAuthStateChange((_e, s) => {
    const u = s?.user || null;
    if (!!u !== !!state.user) { state.user = u; u ? start() : showSignin(); }
  });
  state.user ? start() : showSignin();
}

function showSignin() {
  $("app").hidden = true; $("head-actions").hidden = true; $("signin").hidden = false;
  signinForm($("signin"));
}

async function start() {
  $("signin").hidden = true; $("app").hidden = false; $("head-actions").hidden = false;
  $("tasks").innerHTML = `<div class="empty"><p>Loading…</p></div>`;
  await reload();
}

async function reload() {
  const [t, l, d, p, b] = await Promise.all([
    supabase.from("care_tasks").select("*").order("next_due", { nullsFirst: false }),
    supabase.from("care_log").select("*").order("done_on", { ascending: false }).order("created_at", { ascending: false }).limit(60),
    supabase.from("care_log").select("task_id, done_on").not("task_id", "is", null).order("done_on", { ascending: false }),
    supabase.from("plants").select("id, name, bed_id, status").order("name"),
    supabase.from("beds").select("id, name").order("sort_order").order("name"),
  ]);
  const err = t.error || l.error || d.error || p.error || b.error;
  if (err) { toast("Couldn't load care: " + esc(err.message), 6000); return; }
  state.tasks = t.data; state.log = l.data; state.plants = p.data; state.beds = b.data;
  state.lastDone = {};
  for (const r of d.data) state.lastDone[r.task_id] ||= r.done_on;
  render();
}

// ------------------------------------------------------------------ render

function target(x) {
  if (x.plant_id) return state.plants.find(p => p.id === x.plant_id)?.name || "A rose";
  if (x.bed_id) return state.beds.find(b => b.id === x.bed_id)?.name || "A bed";
  return "All roses";
}

function schedule(t) {
  if (t.every_n) return t.every_n === 1 ? `Every ${t.every_unit}` : `Every ${t.every_n} ${t.every_unit}s`;
  if (t.window_start) {
    const y = today().slice(0, 4);
    return `Yearly, ${short(onYear(y, t.window_start))} – ${short(onYear(y, t.window_end || t.window_start))}`;
  }
  return "One time";
}

/** -> {bucket, label} where bucket is overdue | now | soon | later | none */
function dueInfo(t) {
  const now = today();
  if (!t.next_due) return { bucket: "none", label: "No date set" };
  if (t.window_start) {
    const [s, e] = windowRange(t.next_due, t);
    if (now > e) return { bucket: "overdue", label: `Window ended ${short(e)}` };
    if (now >= s) return { bucket: "now", label: `Now, until ${short(e)}` };
    const d = daysBetween(now, s);
    return { bucket: d <= 7 ? "now" : d <= 60 ? "soon" : "later", label: `Starts ${short(s)}` };
  }
  const d = daysBetween(now, t.next_due);
  if (d < 0) return { bucket: "overdue", label: `Overdue by ${-d} day${d === -1 ? "" : "s"}` };
  if (d === 0) return { bucket: "now", label: "Due today" };
  if (d === 1) return { bucket: "now", label: "Due tomorrow" };
  if (d <= 7) return { bucket: "now", label: `Due in ${d} days` };
  return { bucket: d <= 60 ? "soon" : "later", label: `Due ${fmtDate(t.next_due)}` };
}

function taskRow(t, info) {
  const [, , icon] = kindOf(t.kind);
  const last = state.lastDone[t.id];
  return `<div class="task ${info.bucket}" data-task="${t.id}">
    <div class="icon" aria-hidden="true">${icon}</div>
    <div>
      <div class="title">${esc(t.title)}</div>
      <div class="meta">${esc(target(t))} · ${esc(schedule(t))}${last ? ` · last done ${esc(short(last))}` : ""}</div>
      <div class="due">${esc(info.label)}</div>
    </div>
    <div class="acts">
      ${t.active ? `<button class="btn small primary" type="button" data-done>✓ Done</button>
      <button class="btn small" type="button" data-log-task>Log…</button>` : ""}
      <button class="btn small" type="button" data-edit>Edit</button>
    </div></div>`;
}

function render() {
  const active = state.tasks.filter(t => t.active);
  const paused = state.tasks.filter(t => !t.active);
  if (!state.tasks.length) {
    $("tasks").innerHTML = `<div class="empty"><h3>No care routines yet</h3>
      <p>Set up feeding, pruning, spraying and winter prep, and Rose Manager shows what's due.</p>
      <div class="btns"><button class="btn primary" type="button" data-starter>Add starter routines</button>
      <button class="btn" type="button" data-new>＋ New routine</button></div></div>`;
  } else {
    const order = [["overdue", "Overdue"], ["now", "This week"], ["soon", "Coming up"], ["later", "Later"], ["none", "No date"]];
    const groups = {};
    for (const t of active) { const i = dueInfo(t); (groups[i.bucket] ||= []).push([t, i]); }
    for (const g of Object.values(groups)) g.sort((a, b) => (a[0].next_due || "9") < (b[0].next_due || "9") ? -1 : 1);
    $("tasks").innerHTML = order.filter(([k]) => groups[k]).map(([k, label]) => `<div class="section ${k}">
        <h2>${label} <span class="n">${groups[k].length}</span></h2>
        <div class="tasks">${groups[k].map(([t, i]) => taskRow(t, i)).join("")}</div></div>`).join("") +
      (active.length ? "" : `<div class="empty"><p>Nothing active. Paused and finished routines are below.</p></div>`) +
      (paused.length ? `<details class="paused section"><summary>Paused or finished (${paused.length})</summary>
        <div class="tasks">${paused.map(t => taskRow(t, { bucket: "", label: "Paused" })).join("")}</div></details>` : "") +
      `<p style="margin-top:4px"><button class="linkish" type="button" data-starter>Add starter routines</button></p>`;
  }

  $("log").innerHTML = state.log.length ? state.log.map(e => {
    const [, label, icon] = kindOf(e.kind);
    const task = state.tasks.find(t => t.id === e.task_id);
    return `<div class="entry" data-log="${e.id}"><span aria-hidden="true">${icon}</span>
      <div><div class="what">${esc(task?.title || label)} · ${esc(target(e))}</div>
      <div class="sub">${esc(fmtDate(e.done_on))}${e.notes ? " · " + esc(e.notes) : ""}</div></div>
      <button class="del" type="button" data-del-log title="Delete entry" aria-label="Delete entry">×</button></div>`;
  }).join("") : `<p class="hint" style="margin:0">Nothing logged yet. Click ✓ Done on a routine, or use Log care.</p>`;
}

// ------------------------------------------------------------------ actions

document.addEventListener("click", async e => {
  if (e.target.closest("[data-new]")) return openTask();
  if (e.target.closest("[data-starter]")) return openStarter();
  const row = e.target.closest("[data-task]");
  const task = row && state.tasks.find(t => t.id === row.dataset.task);
  if (task && e.target.closest("[data-edit]")) return openTask(task);
  if (task && e.target.closest("[data-log-task]")) return openLog(task);
  if (task && e.target.closest("[data-done]")) return markDone(task, e.target.closest("[data-done]"));
  if (e.target.closest("[data-del-log]")) {
    const id = e.target.closest("[data-log]").dataset.log;
    if (!confirm("Delete this log entry? (A routine's next due date stays where it is.)")) return;
    const { error } = await supabase.from("care_log").delete().eq("id", id);
    if (error) return toast(esc(error.message));
    reload();
  }
});
$("new-task").addEventListener("click", () => openTask());
$("log-btn").addEventListener("click", () => openLog());
document.querySelectorAll("dialog").forEach(d => d.addEventListener("click", e => {
  if (e.target.closest("[data-close]") || e.target === d) d.close();
}));

async function logFor(task, done_on, notes) {
  return supabase.from("care_log").insert({
    task_id: task?.id || null, kind: task.kind, done_on, notes: notes || null,
    plant_id: task.plant_id || null, bed_id: task.bed_id || null,
  }).select().single();
}

async function markDone(task, btn) {
  btn.disabled = true;
  const before = { next_due: task.next_due, active: task.active };
  const { data, error } = await logFor(task, today());
  if (error) { btn.disabled = false; return toast("Couldn't log: " + esc(error.message), 6000); }
  await reload();
  const after = state.tasks.find(t => t.id === task.id);
  const next = after?.next_due && after.active ? ` Next: ${short(after.next_due)}.` : "";
  toast(`Logged ${esc(task.title)}.${esc(next)} <a href="#" id="undo">Undo</a>`, 8000);
  document.getElementById("undo").onclick = async ev => {
    ev.preventDefault();
    await supabase.from("care_log").delete().eq("id", data.id);
    await supabase.from("care_tasks").update(before).eq("id", task.id);
    toast("Undone"); reload();
  };
}

// ------------------------------------------------------------------ target pickers (shared by both forms)

function fillTargets(bedSel, plantSel, bedId, plantId) {
  $(bedSel).innerHTML = state.beds.length
    ? state.beds.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join("")
    : `<option value="">No beds yet: add them on My roses</option>`;
  const growing = state.plants.filter(p => p.status === "growing");
  const others = state.plants.filter(p => p.status !== "growing");
  $(plantSel).innerHTML = state.plants.length
    ? `<optgroup label="Growing">${growing.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</optgroup>` +
      (others.length ? `<optgroup label="Other">${others.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</optgroup>` : "")
    : `<option value="">No roses yet: add them on My roses</option>`;
  if (bedId) $(bedSel).value = bedId;
  if (plantId) $(plantSel).value = plantId;
}

function radio(name) { return document.querySelector(`input[name="${name}"]:checked`).value; }
function setRadio(name, v) { document.querySelector(`input[name="${name}"][value="${v}"]`).checked = true; }

// ------------------------------------------------------------------ routine form

let editing = null;
$("t-kind").innerHTML = CARE_KINDS.map(([v, l, i]) => `<option value="${v}">${i} ${l}</option>`).join("");
$("l-kind").innerHTML = $("t-kind").innerHTML;

function syncTaskForm() {
  const sc = radio("scope"), sh = radio("sched");
  $("t-bed-wrap").hidden = sc !== "bed"; $("t-plant-wrap").hidden = sc !== "plant";
  $("s-repeat").hidden = sh !== "repeat"; $("s-window").hidden = sh !== "window"; $("s-once").hidden = sh !== "once";
  $("t-first").required = sh === "repeat"; $("t-wstart").required = sh === "window"; $("t-date").required = sh === "once";
}
$("t-scope").addEventListener("change", syncTaskForm);
$("t-sched").addEventListener("change", syncTaskForm);
$("t-kind").addEventListener("change", () => {
  if (!editing && !$("t-title").dataset.touched) $("t-title").value = kindOf($("t-kind").value)[1];
});
$("t-title").addEventListener("input", () => $("t-title").dataset.touched = "1");

function openTask(t = null) {
  editing = t;
  $("task-title").textContent = t ? "Edit routine" : "New routine";
  $("t-kind").value = t?.kind || "feed";
  $("t-title").value = t?.title || "Feed"; delete $("t-title").dataset.touched;
  setRadio("scope", t?.scope || "all");
  fillTargets("t-bed", "t-plant", t?.bed_id, t?.plant_id);
  const sched = t ? (t.every_n ? "repeat" : t.window_start ? "window" : "once") : "repeat";
  setRadio("sched", sched);
  $("t-n").value = t?.every_n || 4; $("t-unit").value = t?.every_unit || "week";
  $("t-first").value = (sched === "repeat" && t?.next_due) || today();
  const y = today().slice(0, 4);
  $("t-wstart").value = t?.window_start ? onYear(y, t.window_start) : "";
  $("t-wend").value = t?.window_end ? onYear(y, t.window_end) : "";
  $("t-date").value = (sched === "once" && t?.next_due) || "";
  $("t-notes").value = t?.notes || "";
  $("t-active").checked = t ? t.active : true;
  $("t-delete").hidden = !t;
  syncTaskForm();
  $("task-dialog").showModal();
}

$("task-form").addEventListener("submit", async e => {
  e.preventDefault();
  const scope = radio("scope"), sched = radio("sched");
  const row = {
    kind: $("t-kind").value, title: $("t-title").value.trim(), scope,
    bed_id: scope === "bed" ? $("t-bed").value || null : null,
    plant_id: scope === "plant" ? $("t-plant").value || null : null,
    every_n: null, every_unit: null, window_start: null, window_end: null,
    notes: $("t-notes").value.trim() || null, active: $("t-active").checked,
  };
  if ((scope === "bed" && !row.bed_id) || (scope === "plant" && !row.plant_id)) return toast("Pick which bed or rose this is for.");
  if (sched === "repeat") {
    row.every_n = Math.max(1, parseInt($("t-n").value) || 1); row.every_unit = $("t-unit").value;
    row.next_due = $("t-first").value || today();
  } else if (sched === "window") {
    row.window_start = mmdd($("t-wstart").value);
    row.window_end = mmdd($("t-wend").value) || row.window_start;
    const same = editing && editing.window_start === row.window_start && editing.window_end === row.window_end && editing.next_due;
    row.next_due = same ? editing.next_due : nextWindow(row.window_start, row.window_end);
  } else {
    row.next_due = $("t-date").value;
  }
  if (!row.active && editing?.active === false && editing.next_due && sched !== "repeat") row.next_due = editing.next_due;
  const q = editing ? supabase.from("care_tasks").update(row).eq("id", editing.id) : supabase.from("care_tasks").insert(row);
  const { error } = await q;
  if (error) return toast("Couldn't save: " + esc(error.message), 6000);
  $("task-dialog").close();
  toast(editing ? "Routine saved" : "Routine added");
  reload();
});

$("t-delete").addEventListener("click", async () => {
  if (!editing || !confirm(`Delete the routine "${editing.title}"? Past log entries are kept.`)) return;
  const { error } = await supabase.from("care_tasks").delete().eq("id", editing.id);
  if (error) return toast(esc(error.message));
  $("task-dialog").close(); toast("Routine deleted"); reload();
});

// ------------------------------------------------------------------ log form

let logTask = null;
function syncLogForm() {
  const sc = radio("lscope");
  $("l-bed-wrap").hidden = sc !== "bed"; $("l-plant-wrap").hidden = sc !== "plant";
}
$("l-scope").addEventListener("change", syncLogForm);

function openLog(task = null) {
  logTask = task;
  $("log-title").textContent = task ? `Log: ${task.title}` : "Log care";
  $("l-kind").value = task?.kind || "feed"; $("l-kind").disabled = !!task;
  $("l-date").value = today(); $("l-notes").value = "";
  $("l-scope-wrap").hidden = !!task;
  setRadio("lscope", task?.scope || "all");
  fillTargets("l-bed", "l-plant", task?.bed_id, task?.plant_id);
  syncLogForm();
  if (task) { $("l-bed-wrap").hidden = true; $("l-plant-wrap").hidden = true; }
  $("log-dialog").showModal();
}

$("log-form").addEventListener("submit", async e => {
  e.preventDefault();
  let res;
  if (logTask) {
    res = await logFor(logTask, $("l-date").value, $("l-notes").value.trim());
  } else {
    const sc = radio("lscope");
    const row = { kind: $("l-kind").value, done_on: $("l-date").value, notes: $("l-notes").value.trim() || null,
      bed_id: sc === "bed" ? $("l-bed").value || null : null, plant_id: sc === "plant" ? $("l-plant").value || null : null };
    if ((sc === "bed" && !row.bed_id) || (sc === "plant" && !row.plant_id)) return toast("Pick which bed or rose this was for.");
    res = await supabase.from("care_log").insert(row);
  }
  if (res.error) return toast("Couldn't save: " + esc(res.error.message), 6000);
  $("log-dialog").close(); toast("Logged"); reload();
});

// ------------------------------------------------------------------ starter routines

function seasonal(fromMD, toMD) {
  // first due date for a repeating routine that only makes sense in season
  const now = today(), y = +now.slice(0, 4);
  const s = onYear(y, fromMD), e = onYear(y, toMD);
  return now < s ? s : now <= e ? now : onYear(y + 1, fromMD);
}

const STARTERS = [
  { kind: "spray", title: "Dormant spray", window: ["02-15", "03-15"], why: "Lime sulfur or horticultural oil before buds break" },
  { kind: "prune", title: "Spring pruning", window: ["03-01", "04-15"], why: "When forsythia blooms; remove dead, crossing and weak canes" },
  { kind: "feed", title: "First feeding", window: ["04-01", "04-30"], why: "As new leaves open" },
  { kind: "feed", title: "Feed", every: [4, "week"], from: ["05-01", "08-15"], why: "Every 4 weeks through summer" },
  { kind: "water", title: "Water deeply", every: [1, "week"], from: ["05-15", "09-30"], why: "About an inch a week, at the base" },
  { kind: "deadhead", title: "Deadhead", every: [1, "week"], from: ["06-01", "09-15"], why: "Keeps repeat bloomers flowering" },
  { kind: "feed", title: "Last feeding of the year", window: ["08-01", "08-15"], why: "Stop feeding so canes harden before frost" },
  { kind: "winterize", title: "Winter protection", window: ["11-01", "11-30"], why: "Mound soil or mulch over the crown after hard frost" },
];

function openStarter() {
  const have = new Set(state.tasks.map(t => t.title.toLowerCase()));
  $("starter-list").innerHTML = STARTERS.map((s, i) => {
    const when = s.window ? `Yearly, ${short("2027-" + s.window[0])} – ${short("2027-" + s.window[1])}`
      : `Every ${s.every[0] === 1 ? s.every[1] : s.every[0] + " " + s.every[1] + "s"}, starting ${short(seasonal(...s.from))}`;
    const dup = have.has(s.title.toLowerCase());
    return `<label><input type="checkbox" value="${i}" ${dup ? "" : "checked"}>
      <span>${kindOf(s.kind)[2]} <b>${esc(s.title)}</b>${dup ? " (already added)" : ""}<small>${esc(when)} · ${esc(s.why)}</small></span></label>`;
  }).join("");
  $("starter-dialog").showModal();
}

$("starter-form").addEventListener("submit", async e => {
  e.preventDefault();
  const picked = [...$("starter-list").querySelectorAll("input:checked")].map(i => STARTERS[+i.value]);
  if (!picked.length) return $("starter-dialog").close();
  const rows = picked.map(s => ({
    kind: s.kind, title: s.title, scope: "all", notes: s.why,
    every_n: s.every?.[0] || null, every_unit: s.every?.[1] || null,
    window_start: s.window?.[0] || null, window_end: s.window?.[1] || null,
    next_due: s.window ? nextWindow(s.window[0], s.window[1]) : seasonal(...s.from),
  }));
  const { error } = await supabase.from("care_tasks").insert(rows);
  if (error) return toast("Couldn't add: " + esc(error.message), 6000);
  $("starter-dialog").close(); toast(`Added ${rows.length} routine${rows.length > 1 ? "s" : ""}`); reload();
});
