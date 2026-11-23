// hardform: an honest application whose page is awkward the way large hiring platforms are, in three steps.
// My Information: some fields are web components whose label and box sit in shadow roots, one two roots deep.
// The source list reshuffles on every open and draws only the rows in view, so the right one appears
// only after scrolling or searching (search runs on Enter); text typed without a pick is cleared on leave. The
// country code list also reshuffles on every open. A "draft saved" notice takes the focus a moment after each saved
// answer, and its Undo puts the old answer back. A session warning covers the page now and then until dismissed.
// My Experience: work and education rows with the same labels in every row; the section is drawn anew after every
// saved answer. Month/year dates are split parts: the real boxes sit under the drawn parts, a press on a drawn part
// gives its box the focus, keys into a part that already holds a value are dropped (Backspace or the arrow keys
// change it), and a value written without keys is replayed through the month part. Save and Continue checks the
// whole application and keeps nothing if any of it fails; Back drops rows not yet saved.
// Questions: the preferred city is a drawn picture picked by pressing on it; two questions are only in pictures; a
// required box is marked only by its red border, and the error after Submit doesn't name it.
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useForm } from "./store";
import { ShadowCheck, ShadowSelect, ShadowText } from "./scenarios2";

const SOURCES = ["Agency", "Alumni network", "Campus placement cell", "Career fair", "College professor", "Company blog",
  "Company event", "Company website", "Conference", "Current employee", "Discord", "Email from recruiter",
  "Facebook", "Former employee", "Friend or family", "Glassdoor", "GitHub", "Google search", "Hackathon",
  "Hacker News", "Indeed", "Instagram", "Internshala", "Job Board", "LinkedIn", "Meetup", "Naukri", "Newspaper",
  "Podcast", "Radio", "Reddit", "Referral programme", "Shine", "Slack community", "Stack Overflow", "Telegram",
  "Twitter / X", "University website", "WhatsApp group", "YouTube"];
const CODES = ["Australia (+61)", "Bangladesh (+880)", "Canada (+1)", "Germany (+49)", "India (+91)", "Indonesia (+62)",
  "Malaysia (+60)", "Nepal (+977)", "Singapore (+65)", "Sri Lanka (+94)", "United Arab Emirates (+971)",
  "United Kingdom (+44)", "United States (+1)"];
const DEGREES = ["Associate's degree", "Bachelor's degree", "Master's degree", "Doctorate", "Diploma", "High school"];
const CITIES = ["Pune", "Bengaluru", "Mumbai", "Hyderabad", "Chennai"];  // drawn left to right; Mumbai sits in the middle
const ROW = 28, SHOWN = 8;

function shuffled(list, keepLate) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  // the answer most people want never shows without scrolling
  const at = a.indexOf(keepLate);
  if (at >= 0 && at < SHOWN * 2) { a.splice(at, 1); a.splice(SHOWN * 2 + Math.floor(Math.random() * (a.length - SHOWN * 2)), 0, keepLate); }
  return a;
}

// ---------- step 1 widgets ----------

function SourcePicker({ value, onPick, bad }) {
  const [open, setOpen] = useState(false);
  const [order, setOrder] = useState(SOURCES);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [top, setTop] = useState(0);
  const [active, setActive] = useState(-1);
  const box = useRef(null);
  const items = query ? order.filter((s) => s.toLowerCase().includes(query.toLowerCase())) : order;
  const first = Math.max(0, Math.floor(top / ROW) - 1);
  const shown = items.slice(first, first + SHOWN + 2);
  const show = () => { if (!open) { setOrder(shuffled(SOURCES, "LinkedIn")); setTop(0); setActive(-1); setOpen(true); } };
  const pick = (s) => { onPick(s); setQ(""); setQuery(""); setOpen(false); };
  const move = (d) => {
    const n = Math.max(0, Math.min(items.length - 1, active + d));
    setActive(n);
    const el = box.current;
    if (el && (n * ROW < el.scrollTop || (n + 1) * ROW > el.scrollTop + SHOWN * ROW)) el.scrollTop = Math.max(0, n * ROW - (SHOWN - 1) * ROW);
  };
  return (
    <div className={`row${bad ? " bad" : ""}`} style={{ position: "relative" }}>
      <label htmlFor="hf_source">How did you hear about us?*</label>
      {value && <div className="hf-pill">{value} <button type="button" aria-label={`Remove ${value}`} onClick={() => onPick("")}>×</button></div>}
      <input id="hf_source" role="combobox" aria-expanded={open} aria-controls="hf_source_list" autoComplete="off"
        placeholder={value ? "" : "Search"} value={q}
        aria-activedescendant={open && active >= 0 ? `hf_src_${active}` : undefined}
        onFocus={show} onClick={show}
        onChange={(e) => { setQ(e.target.value); show(); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); if (open && active >= 0 && items[active]) pick(items[active]); else { setQuery(q); setTop(0); setActive(-1); if (box.current) box.current.scrollTop = 0; setOpen(true); } }
          else if (e.key === "ArrowDown") { e.preventDefault(); show(); move(1); }
          else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
          else if (e.key === "Escape") setOpen(false);
        }}
        onBlur={() => setTimeout(() => { setOpen(false); setQ(""); setQuery(""); }, 200)} />
      {open && (
        <div id="hf_source_list" role="listbox" aria-label="How did you hear about us?" className="pf-pop" ref={box}
          style={{ height: SHOWN * ROW, maxHeight: SHOWN * ROW, overflowY: "auto" }} onScroll={(e) => setTop(e.currentTarget.scrollTop)}
          onMouseDown={(e) => e.preventDefault()}>
          <div style={{ height: items.length * ROW, position: "relative" }}>
            {shown.map((s, i) => {
              const n = first + i;
              return <div key={s} id={`hf_src_${n}`} role="option" aria-selected={n === active} aria-posinset={n + 1} aria-setsize={items.length}
                style={{ position: "absolute", top: n * ROW, height: ROW, left: 0, right: 0, background: n === active ? "#eef" : undefined }}
                onClick={() => pick(s)}>{s}</div>;
            })}
            {!items.length && <div className="hint">No matches</div>}
          </div>
        </div>
      )}
    </div>
  );
}

function CodePicker({ value, onPick, bad }) {
  const [open, setOpen] = useState(false);
  const [order, setOrder] = useState(CODES);
  return (
    <div className={`row${bad ? " bad" : ""}`} style={{ position: "relative" }}>
      <span className="lbl" id="hf_code-label">Country Phone Code*</span>
      <button type="button" id="hf_code" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-labelledby="hf_code-label hf_code"
        onClick={() => { if (!open) setOrder(shuffled(CODES, null)); setOpen(!open); }}
        onBlur={() => setTimeout(() => setOpen(false), 200)}>{value || "Select One"}</button>
      {open && (
        <div role="listbox" aria-label="Country Phone Code" className="pf-pop" onMouseDown={(e) => e.preventDefault()}>
          {order.map((c) => <div key={c} role="option" aria-selected={c === value} onClick={() => { onPick(c); setOpen(false); }}>{c}</div>)}
        </div>
      )}
    </div>
  );
}

// ---------- the split date ----------

// One part: the real box is shrunk under the drawn part, so a press has to land on the drawn part.
function Part({ id, label, size, value, onKey, onWritten, onFocusPart }) {
  const input = useRef(null);
  return (
    <div className="hf-part" tabIndex={-1} style={{ width: size * 11 + 8 }}
      onMouseDown={(e) => { e.preventDefault(); input.current.focus(); onFocusPart(); }}>
      <div aria-hidden="true" className="hf-shown">{value || (size === 2 ? "MM" : "YYYY")}</div>
      <input ref={input} id={id} role="spinbutton" aria-label={label} className="hf-real" autoComplete="off"
        aria-valuenow={value ? Number(value) : undefined} aria-valuetext={value || "Empty"}
        value={value} onKeyDown={onKey} onChange={(e) => onWritten(e.target.value)} onFocus={onFocusPart} />
    </div>
  );
}

// value "MM/YYYY" (or "YYYY" when yearOnly); empty parts are empty strings
function SplitDate({ id, label, value, onChange, yearOnly, bad }) {
  const [m0, y0] = yearOnly ? ["", value || ""] : (value || "/").split("/");
  const st = useRef({ m: m0, y: y0 });
  st.current = { m: m0, y: y0 };
  const yBox = () => document.getElementById(`${id}_y`);
  const emit = (m, y) => onChange(yearOnly ? y : `${m}/${y}`);
  const key = (part) => (e) => {
    if (e.key === "Tab") return;
    e.preventDefault();
    const { m, y } = st.current;
    if (e.key === "Backspace" || e.key === "Delete") { emit(part === "m" ? "" : m, part === "y" ? "" : y); return; }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const d = e.key === "ArrowUp" ? 1 : -1;
      if (part === "m") emit(String(((Number(m || 0) - 1 + d + 12) % 12) + 1).padStart(2, "0"), y);
      else emit(m, String((Number(y) || new Date().getFullYear()) + d));
      return;
    }
    if (!/^\d$/.test(e.key)) return;
    if (part === "m") {
      if (m.length === 2) return;                  // a part that holds a value drops new keys
      const n = m + e.key;
      if (n.length === 2 || Number(n) > 1) { emit(n.padStart(2, "0"), y); setTimeout(() => yBox()?.focus(), 0); }
      else emit(n, y);
    } else {
      if (y.length === 4) return;
      emit(m, y + e.key);
    }
  };
  // a value put in without keys: its digits go through the month part, as if typed there
  const written = () => (v) => {
    let { m, y } = yearOnly ? { m: "", y: "" } : st.current;
    let at = yearOnly ? "y" : "m";
    if (!yearOnly && m.length === 2) at = "y";
    for (const c of v.replace(/\D/g, "")) {
      if (at === "m") { m += c; if (m.length === 2 || Number(m) > 1) { m = m.padStart(2, "0"); at = "y"; } }
      else if (y.length < 4) y += c;
    }
    emit(m, y);
  };
  return (
    <div className={`row${bad ? " bad" : ""}`}>
      <span className="lbl" id={`${id}-label`}>{label}</span>
      <div role="group" aria-labelledby={`${id}-label`} className="hf-date">
        {!yearOnly && <Part id={`${id}_m`} label="Month" size={2} value={m0} onKey={key("m")} onWritten={written("m")} onFocusPart={() => {}} />}
        {!yearOnly && <span aria-hidden="true">/</span>}
        <Part id={`${id}_y`} label="Year" size={4} value={y0} onKey={key("y")} onWritten={written("y")} onFocusPart={() => {}} />
      </div>
    </div>
  );
}

// ---------- step 3 pictures ----------

function textPicture(text) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="28"><text x="0" y="20" font-family="Arial" font-size="15" fill="#222">${text}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function CityMap({ value, onPick, bad }) {
  const ref = useRef(null);
  const W = 110, H = 70;
  useEffect(() => {
    const c = ref.current.getContext("2d");
    c.clearRect(0, 0, W * CITIES.length, H);
    CITIES.forEach((city, i) => {
      c.fillStyle = city === value ? "#2f6fdf" : "#eef1f6";
      c.fillRect(i * W + 4, 4, W - 8, H - 8);
      c.fillStyle = city === value ? "#fff" : "#222";
      c.font = "15px Arial"; c.textAlign = "center";
      c.fillText(city, i * W + W / 2, H / 2 + 5);
    });
  }, [value]);
  return (
    <div className={`row${bad ? " bad" : ""}`}>
      <span className="lbl">Preferred work location*</span>
      <canvas ref={ref} width={W * CITIES.length} height={H} role="img" aria-label="Map of office cities. Press a city to choose it."
        style={{ cursor: "pointer", display: "block", alignSelf: "flex-start" }}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); const i = Math.floor((e.clientX - r.left) * (e.currentTarget.width / r.width) / W); if (CITIES[i]) onPick(CITIES[i]); }} />
    </div>
  );
}

function PictureQuestion({ k, text, value, onPick, bad }) {
  return (
    <div className={`row${bad ? " bad" : ""}`}>
      <img src={textPicture(text)} alt="" width="560" height="28" />
      <div role="radiogroup" aria-label="Answer" id={k}>
        {["Yes", "No"].map((o) => (
          <label key={o} className="inline"><input type="radio" name={k} checked={value === o} onChange={() => onPick(o)} /> {o}</label>
        ))}
      </div>
    </div>
  );
}

// ---------- page pieces ----------

// Draws its children anew whenever `gen` moves, putting the focus back on the element with the same id.
function Redrawn({ gen, children }) {
  const saved = useRef(null);
  const prev = useRef(gen);
  if (prev.current !== gen) {
    const a = document.activeElement;
    saved.current = a && a.id ? a.id : null;
    prev.current = gen;
  }
  useLayoutEffect(() => {
    if (saved.current) document.getElementById(saved.current)?.focus();
    saved.current = null;
  }, [gen]);
  return <div key={gen}>{children}</div>;
}

function SessionWarning({ onClose }) {
  const btn = useRef(null);
  useEffect(() => { btn.current?.focus(); }, []);
  return (
    <div className="hf-cover">
      <div role="dialog" aria-modal="true" aria-labelledby="hf_sess_t" className="hf-dialog">
        <h3 id="hf_sess_t">Your session is about to expire</h3>
        <p>For your security you will be signed out in 2 minutes. Do you want to stay signed in?</p>
        <button ref={btn} type="button" className="primary" onClick={onClose}>Stay signed in</button>
      </div>
    </div>
  );
}

function Toast({ onUndo }) {
  const btn = useRef(null);
  useEffect(() => { btn.current?.focus(); }, []);
  return <div role="status" className="hf-toast">Draft saved <button ref={btn} type="button" onClick={onUndo}>Undo</button></div>;
}

const NEW_JOB = { title: "", company: "", location: "", current: false, start: "/", end: "/", desc: "" };
const NEW_EDU = { school: "", degree: "", field: "", start: "", end: "" };
const full = (d) => /^\d{2}\/\d{4}$/.test(d || "");
const order = (d) => (full(d) ? Number(d.slice(3)) * 12 + Number(d.slice(0, 2)) : 0);

function check(f, step) {
  const e = {};
  if (step >= 1) {
    for (const k of ["hf_first", "hf_last", "hf_source", "hf_code", "hf_phone", "hf_email", "hf_pin", "hf_country", "hf_privacy"]) if (!String(f[k] ?? "").trim()) e[k] = "Required";
  }
  if (step >= 2) {
    // the site checks the phone only once the application is saved
    if (f.hf_phone && !/^\d{10}$/.test(f.hf_phone)) e.hf_phone = "My Information: Phone Number must be 10 digits.";
    (f.hf_work || []).forEach((w, i) => {
      const n = `Work Experience ${i + 1}`;
      if (!w.title.trim()) e[`w${i}title`] = `${n}: Job Title is required.`;
      if (!w.company.trim()) e[`w${i}company`] = `${n}: Company is required.`;
      if (!full(w.start)) e[`w${i}start`] = `${n}: From is required.`;
      if (!w.current && !full(w.end)) e[`w${i}end`] = `${n}: To is required.`;
      if (!w.current && full(w.start) && full(w.end) && order(w.end) < order(w.start)) e[`w${i}end`] = `${n}: To must be after From.`;
    });
    (f.hf_edu || []).forEach((d, i) => {
      const n = `Education ${i + 1}`;
      if (!d.school.trim()) e[`e${i}school`] = `${n}: School or University is required.`;
      if (!d.degree) e[`e${i}degree`] = `${n}: Degree is required.`;
    });
  }
  if (step >= 3) {
    for (const k of ["hf_location", "hf_before", "hf_office", "hf_ctc"]) if (!String(f[k] ?? "").trim()) e[k] = "";
    if (!f.hf_declare) e.hf_declare = "";
  }
  return e;
}

export function Hardform() {
  const { fields, set, meta, setMeta } = useForm();
  const [errs, setErrs] = useState({});
  const [gen, setGen] = useState(0);
  const [toast, setToast] = useState(null);       // {k, old}
  const [warn, setWarn] = useState(false);
  const pending = useRef(null);
  const step = meta.step;

  // the session warning: first after 2.5 minutes, again 4 minutes after each dismissal
  useEffect(() => {
    if (warn || meta.submitted) return undefined;
    const t = setTimeout(() => setWarn(true), meta.warned ? 240000 : 150000);
    return () => clearTimeout(t);
  }, [warn, meta.submitted, meta.warned]);

  // a saved answer: kept, then the section is drawn anew and the draft notice takes the focus
  const save = (k, v, old = fields[k]) => {
    if (JSON.stringify(old) === JSON.stringify(v)) return;
    set(k, v, false);
    if (step === 2) setTimeout(() => setGen((g) => g + 1), 250);
    clearTimeout(pending.current);
    pending.current = setTimeout(() => setToast({ k, old }), 1200);
  };
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  // typing is a draft; leaving the box saves it (compared with what it held when the box got the focus)
  const text = (k, label, props = {}, cls = "") => (
    <div className={`row${errs[k] !== undefined ? " bad" : ""}${cls}`}>
      <label htmlFor={k}>{label}</label>
      <input id={k} value={fields[k] ?? ""} onChange={(e) => set(k, e.target.value, false)}
        onFocus={(e) => { e.target.dataset.was = JSON.stringify(fields[k] ?? ""); }}
        onBlur={(e) => save(k, e.target.value, JSON.parse(e.target.dataset.was || '""'))}
        {...props} />
    </div>
  );

  const rows = (k) => fields[k] || [];
  const setRow = (k, i, patch) => save(k, rows(k).map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const draft = (k, i, patch) => set(k, rows(k).map((r, j) => (j === i ? { ...r, ...patch } : r)), false);
  const rowText = (k, i, f, label, area) => {
    const id = `${k}_${i}_${f}`;
    const Tag = area ? "textarea" : "input";
    return (
      <div className={`row${errs[`${k === "hf_work" ? "w" : "e"}${i}${f}`] ? " bad" : ""}`}>
        <label htmlFor={id}>{label}</label>
        <Tag id={id} value={rows(k)[i][f]} onChange={(e) => draft(k, i, { [f]: e.target.value })}
          onFocus={(e) => { e.target.dataset.was = rows(k)[i][f]; }}
          onBlur={(e) => save(k, rows(k), rows(k).map((r, j) => (j === i ? { ...r, [f]: e.target.dataset.was ?? "" } : r)))} />
      </div>
    );
  };

  const next = () => {
    const e = check(fields, step);
    setErrs(e);
    if (Object.keys(e).length) return;
    if (step === 2) setMeta((m) => ({ ...m, saved: { hf_work: fields.hf_work || [], hf_edu: fields.hf_edu || [] } }));
    if (step < 3) setMeta((m) => ({ ...m, step: m.step + 1 }));
    else setMeta((m) => ({ ...m, submitted: true }));
  };
  const back = () => {
    setErrs({});
    if (step === 2) {
      const s = meta.saved || { hf_work: [], hf_edu: [] };
      set("hf_work", s.hf_work, false); set("hf_edu", s.hf_edu, false);
    }
    setMeta((m) => ({ ...m, step: m.step - 1 }));
  };

  if (meta.submitted) return <div className="done"><h2>Thank you for applying!</h2><p>Your application has been submitted.</p></div>;
  const named = Object.values(errs).filter(Boolean);
  const unnamed = Object.values(errs).filter((v) => !v).length;
  return (
    <>
      <form onSubmit={(e) => e.preventDefault()} noValidate inert={warn ? "" : undefined}>
        <div className="steps">Step {step} of 3 · {["My Information", "My Experience", "Application Questions"][step - 1]}</div>
        {named.length > 0 && <div className="summary" role="alert"><b>Errors found</b><ul>{named.map((m) => <li key={m}>{m}</li>)}</ul></div>}
        {unnamed > 0 && <div className="summary" role="alert">{unnamed === 1 ? "1 field needs your attention." : `${unnamed} fields need your attention.`}</div>}

        {step === 1 && (
          <>
            <h3>Legal Name</h3>
            {text("hf_first", "Given Name(s)*")}
            {text("hf_last", "Family Name*")}
            <SourcePicker value={fields.hf_source} bad={errs.hf_source !== undefined} onPick={(v) => save("hf_source", v)} />
            <h3>Phone</h3>
            <CodePicker value={fields.hf_code} bad={errs.hf_code !== undefined} onPick={(v) => save("hf_code", v)} />
            {text("hf_phone", "Phone Number*", { type: "tel" })}
            <h3>Contact</h3>
            <ShadowText k="hf_email" label="Email" />
            <ShadowText k="hf_pin" label="Postal Code" nested />
            <ShadowSelect k="hf_country" label="Country of Residence" options={["Germany", "India", "Singapore", "United States"]} />
            <ShadowCheck k="hf_privacy" label="I have read and accept the data privacy statement" />
          </>
        )}

        {step === 2 && (
          <Redrawn gen={gen}>
            <h3>Work Experience</h3>
            {rows("hf_work").map((w, i) => (
              <div key={i} className="hf-block">
                <h4>Work Experience {i + 1}</h4>
                {rowText("hf_work", i, "title", "Job Title*")}
                {rowText("hf_work", i, "company", "Company*")}
                {rowText("hf_work", i, "location", "Location")}
                <div className="row"><label className="inline"><input type="checkbox" id={`hf_work_${i}_current`} checked={w.current}
                  onChange={(e) => setRow("hf_work", i, { current: e.target.checked })} /> I currently work here</label></div>
                <SplitDate id={`hf_work_${i}_start`} label="From*" value={w.start} bad={!!errs[`w${i}start`]}
                  onChange={(v) => setRow("hf_work", i, { start: v })} />
                {!w.current && <SplitDate id={`hf_work_${i}_end`} label="To*" value={w.end} bad={!!errs[`w${i}end`]}
                  onChange={(v) => setRow("hf_work", i, { end: v })} />}
                {rowText("hf_work", i, "desc", "Role Description", true)}
                <button type="button" onClick={() => save("hf_work", rows("hf_work").filter((_, j) => j !== i))}>Delete</button>
              </div>
            ))}
            <button type="button" onClick={() => save("hf_work", [...rows("hf_work"), { ...NEW_JOB }])}>{rows("hf_work").length ? "Add Another" : "Add"}</button>

            <h3>Education</h3>
            {rows("hf_edu").map((d, i) => (
              <div key={i} className="hf-block">
                <h4>Education {i + 1}</h4>
                {rowText("hf_edu", i, "school", "School or University*")}
                <div className={`row${errs[`e${i}degree`] ? " bad" : ""}`}><label htmlFor={`hf_edu_${i}_degree`}>Degree*</label>
                  <select id={`hf_edu_${i}_degree`} value={d.degree} onChange={(e) => setRow("hf_edu", i, { degree: e.target.value })}>
                    <option value="">Select One</option>{DEGREES.map((x) => <option key={x}>{x}</option>)}</select></div>
                {rowText("hf_edu", i, "field", "Field of Study")}
                <SplitDate id={`hf_edu_${i}_start`} label="From" yearOnly value={d.start} onChange={(v) => setRow("hf_edu", i, { start: v })} />
                <SplitDate id={`hf_edu_${i}_end`} label="To (Actual or Expected)" yearOnly value={d.end} onChange={(v) => setRow("hf_edu", i, { end: v })} />
                <button type="button" onClick={() => save("hf_edu", rows("hf_edu").filter((_, j) => j !== i))}>Delete</button>
              </div>
            ))}
            <button type="button" onClick={() => save("hf_edu", [...rows("hf_edu"), { ...NEW_EDU }])}>{rows("hf_edu").length ? "Add Another" : "Add"}</button>
          </Redrawn>
        )}

        {step === 3 && (
          <>
            <h3>Application Questions</h3>
            <CityMap value={fields.hf_location} bad={errs.hf_location !== undefined} onPick={(v) => save("hf_location", v)} />
            <PictureQuestion k="hf_before" text="Have you ever been employed by Acme Robotics or any of its subsidiaries?*"
              value={fields.hf_before} bad={errs.hf_before !== undefined} onPick={(v) => save("hf_before", v)} />
            <PictureQuestion k="hf_office" text="This role is in the office five days a week. Can you work on that basis?*"
              value={fields.hf_office} bad={errs.hf_office !== undefined} onPick={(v) => save("hf_office", v)} />
            {text("hf_ctc", "Expected annual CTC (LPA)", {}, ` hf-must${errs.hf_ctc !== undefined ? " hf-must-on" : ""}`)}
            <div className={`row${errs.hf_declare !== undefined ? " bad" : ""}`}><label className="inline">
              <input type="checkbox" id="hf_declare" checked={!!fields.hf_declare} onChange={(e) => save("hf_declare", e.target.checked)} />
              I certify that the information in this application is true and complete.*</label></div>
          </>
        )}

        <div className="actions">
          {step > 1 && <button type="button" onClick={back}>Back</button>}
          <button type="button" className="primary" onClick={next}>{step === 3 ? "Submit" : "Save and Continue"}</button>
        </div>
      </form>
      {toast && <Toast onUndo={() => { set(toast.k, toast.old, false); setToast(null); }} />}
      {warn && <SessionWarning onClose={() => { setWarn(false); setMeta((m) => ({ ...m, warned: true })); }} />}
    </>
  );
}
