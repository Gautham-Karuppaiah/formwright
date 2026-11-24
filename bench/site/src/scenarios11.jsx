// entryform: typed answers and lists of entries, in one three-step application. Step 1 holds every plain HTML
// control a form uses. Step 2:
// Work entries imported from the resume with mistakes (a job ticked as current, a title holding the company, an end
// date missing, one internship left out), drawn as rows that share their labels and are redrawn whole when one is
// added or deleted, with Delete beside each row and Add Another under them; an end date the page refuses when it is
// not after the start; a saved degree card whose Edit shows only on hover or focus, with a wrong score; school marks
// as an editable grid; saved languages in a read-only table, the saved one left out of the next entry's list; skills
// in a tree grid whose groups start closed. Step 3: two address groups with the same labels, an address whose every
// answer decides the next one's options, an education entry added in a dialog with an "are you sure", a rank of
// locations, then questions only the applicant can answer (no right option, a number not in the profile, a choice
// only they can make), so a correct run stops there to ask.
import React from "react";
import { Actions, AddressBlock, Shell } from "./scenarios";
import { MONTHS, PROFICIENCY } from "./data";
import { forget, useForm, useKept, validate } from "./store";
import { Check, DateP, File, HiddenCheck, NativeSelect, Radios, Text } from "./widgets";
import { AddressGroup, Counted, Editable, EducationDialog, Input, MultiFile, NATIONALITIES, NativeMulti, SearchPick, UNIS } from "./scenarios2";

const YEARS = Array.from({ length: 14 }, (_, i) => String(2014 + i));
const WORK_FIELDS = ["title", "company", "location", "start_month", "start_year", "end_month", "end_year"];
const at = (e, p) => Number(e[`${p}_year`]) * 12 + MONTHS.indexOf(e[`${p}_month`]);
const workProblem = (e) => {
  const miss = ["title", "company", "start_month", "start_year"].filter((k) => !e[k]);
  if (!e.current && (!e.end_month || !e.end_year)) miss.push("end date");
  if (miss.length) return `Required: ${miss.join(", ")}`;
  if (!e.current && at(e, "end") <= at(e, "start")) return "The To date must be after the From date.";
  return null;
};

// What the resume parser made of the resume.
const IMPORTED_WORK = [
  { title: "Software Developer Intern", company: "Halcyon Byteworks", location: "Dubai, UAE", start_month: "January",
    start_year: "2026", end_month: "", end_year: "", current: true },
  { title: "Cyber-Security Intern Riverbend Labs", company: "", location: "Chennai, India", start_month: "June",
    start_year: "2025", end_month: "August", end_year: "2025", current: false },
  { title: "ML Intern", company: "Bluefin Analytics Solutions & Technologies", location: "Dubai, UAE", start_month: "June",
    start_year: "2024", end_month: "", end_year: "", current: false },
];
const IMPORTED_DEGREE = [{ id: 1, degree: "Bachelor of Engineering", field: "Computer Science",
  institution: "Coromandel Institute of Technology, Chennai Campus", start_year: "2022", end_year: "2026", score: "82" }];
const SAVED_LANGS = [{ id: 1, language: "English", proficiency: PROFICIENCY[4] }];

// Work entries as rows on the page itself, every row with the same labels. Adding or deleting a row redraws the
// whole list (new elements); Delete removes its row at once.
function WorkRows() {
  const { fields, set, meta } = useForm();
  const list = fields.ef_work || [];
  const [ver, setVer] = useKept("WorkRows.ver", 0);
  const put = (i, k, v, commit) => set("ef_work", list.map((e, j) => (j === i ? { ...e, [k]: v } : e)), commit);
  const sel = (i, k, label, opts) => (
    <div className="row"><label htmlFor={`ef-work-${i}-${k}`}>{label}*</label>
      <select id={`ef-work-${i}-${k}`} value={list[i][k]} onChange={(ev) => put(i, k, ev.target.value)}>
        <option value="">Select One</option>{opts.map((o) => <option key={o}>{o}</option>)}</select></div>
  );
  const txt = (i, k, label, req) => (
    <div className="row"><label htmlFor={`ef-work-${i}-${k}`}>{label}{req ? "*" : ""}</label>
      <input id={`ef-work-${i}-${k}`} value={list[i][k]} onChange={(ev) => put(i, k, ev.target.value, false)} onBlur={() => put(i, k, list[i][k])} /></div>
  );
  return (
    <div key={ver}>
      {list.map((e, i) => {
        const bad = meta.errors.includes("ef_work") && workProblem(e);
        return (
          <div key={i} className="entry" role="group" aria-labelledby={`ef-work-${i}-h`}>
            <h4 id={`ef-work-${i}-h`}>Work Experience {i + 1}</h4>
            <button type="button" onClick={() => { set("ef_work", list.filter((_, j) => j !== i)); setVer(ver + 1); }}>Delete</button>
            {txt(i, "title", "Job Title", true)}
            {txt(i, "company", "Company", true)}
            {txt(i, "location", "Location")}
            <label className="inline"><input type="checkbox" id={`ef-work-${i}-current`} checked={e.current}
              onChange={(ev) => put(i, "current", ev.target.checked)} /> I currently work here</label>
            <div className="pair">{sel(i, "start_month", "From month", MONTHS)}{sel(i, "start_year", "From year", YEARS)}</div>
            {!e.current && <div className="pair">{sel(i, "end_month", "To month", MONTHS)}{sel(i, "end_year", "To year", YEARS)}</div>}
            {bad && <div className="err" role="alert">{bad}</div>}
          </div>
        );
      })}
      <button type="button" onClick={() => {
        set("ef_work", [...list, Object.fromEntries([...WORK_FIELDS.map((k) => [k, ""]), ["current", false]])]); setVer(ver + 1);
      }}>Add Another</button>
    </div>
  );
}

// Saved entries as cards; Edit and Delete show only while the card is hovered or focused.
function DegreeCards() {
  const { fields, set } = useForm();
  const list = fields.ef_degree || [];
  const [edit, setEdit] = useKept("DegreeCards.edit", null);
  const [d, setD] = useKept("DegreeCards.d", null);
  const F = [["degree", "Degree"], ["field", "Field of study"], ["institution", "School or university"],
    ["start_year", "From year"], ["end_year", "To year"], ["score", "CGPA / percentage"]];
  if (edit) {
    return (
      <div className="entry" role="group" aria-label="Education entry">
        {F.map(([k, l]) => (
          <div className="row" key={k}><label htmlFor={`ef-deg-${k}`}>{l}*</label>
            <input id={`ef-deg-${k}`} value={d[k]} onChange={(ev) => setD({ ...d, [k]: ev.target.value })} /></div>
        ))}
        <button type="button" className="primary" onClick={() => { set("ef_degree", list.map((x) => (x.id === edit ? d : x))); setEdit(null); }}>Save</button>
        <button type="button" onClick={() => setEdit(null)}>Cancel</button>
      </div>
    );
  }
  return list.map((e) => (
    <div key={e.id} className="card" tabIndex={0}>
      <div className="card-title">{e.degree}, {e.field}</div>
      <div>{e.institution}</div>
      <div>{e.start_year} – {e.end_year} · Score {e.score}</div>
      <div className="card-actions">
        <button type="button" onClick={() => { setD(e); setEdit(e.id); }}>Edit</button>
        <button type="button" onClick={() => set("ef_degree", list.filter((x) => x.id !== e.id))}>Delete</button>
      </div>
    </div>
  ));
}

// An editable grid: a cell becomes a box when clicked or on Enter.
const SCHOOL_COLS = [["level", "Class"], ["board", "Board"], ["school", "School"], ["year", "Year of passing"], ["percent", "Percentage"]];
function SchoolGrid() {
  const { fields, set } = useForm();
  const rows = fields.ef_school || [];
  const [cell, setCell] = useKept("SchoolGrid.cell", null);
  const put = (r, c, v) => set("ef_school", rows.map((x, i) => (i === r ? { ...x, [c]: v } : x)), false);
  return (
    <div className="row">
      <div className="lbl" id="ef-school-lbl">Class X and Class XII marks*</div>
      <table role="grid" aria-labelledby="ef-school-lbl" className="egrid">
        <thead><tr role="row">{SCHOOL_COLS.map(([, h]) => <th role="columnheader" key={h}>{h}</th>)}<th /></tr></thead>
        <tbody>
          {rows.map((x, r) => (
            <tr role="row" key={r}>
              {SCHOOL_COLS.map(([c, h]) => (
                <td role="gridcell" key={c} tabIndex={-1} onClick={() => setCell([r, c])} onKeyDown={(e) => e.key === "Enter" && setCell([r, c])}>
                  {cell && cell[0] === r && cell[1] === c
                    ? <input autoFocus aria-label={`Row ${r + 1}: ${h}`} value={x[c] || ""} onChange={(e) => put(r, c, e.target.value)}
                        onBlur={() => { setCell(null); set("ef_school", (l) => l); }} onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); setCell(null); } }} />
                    : (x[c] || <span className="hint">Click to edit</span>)}
                </td>
              ))}
              <td role="gridcell"><button type="button" aria-label={`Delete row ${r + 1}`}
                onClick={() => set("ef_school", rows.filter((_, i) => i !== r))}>Delete</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" onClick={() => set("ef_school", [...rows, {}])}>+ Add row</button>
    </div>
  );
}

const LANG_LIST = ["Bengali", "English", "French", "German", "Gujarati", "Hindi", "Japanese", "Kannada", "Malayalam",
  "Marathi", "Spanish", "Tamil", "Telugu"];
// Saved languages in a read-only table; the language list of a new entry leaves out the ones already saved.
function LanguageTable() {
  const { fields, set } = useForm();
  const list = fields.ef_languages || [];
  const [adding, setAdding] = useKept("LanguageTable.adding", false);
  const [e, setE] = useKept("LanguageTable.e", { language: "", proficiency: "" });
  const [err, setErr] = useKept("LanguageTable.err", null);
  return (
    <div className="row">
      <table className="egrid" aria-label="Languages">
        <thead><tr><th>Language</th><th>Proficiency</th><th /></tr></thead>
        <tbody>{list.map((x) => (
          <tr key={x.id}><td>{x.language}</td><td>{x.proficiency}</td>
            <td><button type="button" aria-label={`Remove ${x.language}`} onClick={() => set("ef_languages", list.filter((y) => y.id !== x.id))}>Remove</button></td></tr>
        ))}</tbody>
      </table>
      {adding ? (
        <div className="entry" role="group" aria-label="Language entry">
          <div className="row"><label htmlFor="ef-lang">Language*</label>
            <select id="ef-lang" value={e.language} onChange={(ev) => setE({ ...e, language: ev.target.value })}>
              <option value="">Select One</option>
              {LANG_LIST.filter((l) => !list.some((x) => x.language === l)).map((l) => <option key={l}>{l}</option>)}</select></div>
          <div className="row"><label htmlFor="ef-prof">Proficiency*</label>
            <select id="ef-prof" value={e.proficiency} onChange={(ev) => setE({ ...e, proficiency: ev.target.value })}>
              <option value="">Select One</option>{PROFICIENCY.map((p) => <option key={p}>{p}</option>)}</select></div>
          {err && <div className="err" role="alert">{err}</div>}
          <button type="button" className="primary" onClick={() => {
            if (!e.language || !e.proficiency) { setErr("Choose a language and a proficiency."); return; }
            set("ef_languages", [...list, { ...e, id: Date.now() }]); setE({ language: "", proficiency: "" }); setErr(null); setAdding(false);
          }}>Save language</button>
          <button type="button" onClick={() => setAdding(false)}>Cancel</button>
        </div>
      ) : <button type="button" onClick={() => setAdding(true)}>+ Add language</button>}
    </div>
  );
}

const SKILL_GROUPS = [["Programming languages", ["Python", "Java", "C++", "Go", "TypeScript"]],
  ["Frameworks", ["React", "Angular", "Django", "Express"]],
  ["Cloud and tools", ["AWS", "Azure", "Docker", "Kubernetes"]],
  ["Data and machine learning", ["TensorFlow", "PyTorch", "scikit-learn", "Pandas"]]];
// A tree grid: group rows start closed; each skill row has a tick box in its second column.
function SkillTree() {
  const { fields, set } = useForm();
  const v = fields.ef_skills || [];
  const [open, setOpen] = useKept("SkillTree.open", []);
  const flip = (g) => setOpen(open.includes(g) ? open.filter((x) => x !== g) : [...open, g]);
  return (
    <div className="row">
      <div className="lbl" id="ef-skills-lbl">Which of these skills do you have? Tick all that apply.</div>
      <table role="treegrid" aria-labelledby="ef-skills-lbl" className="egrid">
        <thead><tr role="row"><th role="columnheader">Skill</th><th role="columnheader">Used it</th></tr></thead>
        <tbody>
          {SKILL_GROUPS.flatMap(([g, items]) => [
            <tr role="row" key={g} aria-level={1} aria-expanded={open.includes(g)} tabIndex={0} onClick={() => flip(g)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === "ArrowRight" || e.key === "ArrowLeft") flip(g); }}>
              <td role="gridcell"><b>{open.includes(g) ? "▾" : "▸"} {g}</b></td><td role="gridcell" />
            </tr>,
            ...(open.includes(g) ? items.map((s) => (
              <tr role="row" key={s} aria-level={2}>
                <td role="gridcell" style={{ paddingLeft: 24 }}>{s}</td>
                <td role="gridcell"><input type="checkbox" aria-label={s} checked={v.includes(s)}
                  onChange={() => set("ef_skills", v.includes(s) ? v.filter((x) => x !== s) : [...v, s])} /></td>
              </tr>
            )) : []),
          ])}
        </tbody>
      </table>
    </div>
  );
}

// Pick one, then move it up or down.
function Rank({ k, label, start }) {
  const { fields, set } = useForm();
  const list = fields[k] || start;
  const [cur, setCur] = useKept(`EfRank.cur.${k}`, null);
  const move = (d) => {
    const i = list.indexOf(cur);
    if (i < 0 || i + d < 0 || i + d >= list.length) return;
    const l = [...list]; [l[i], l[i + d]] = [l[i + d], l[i]]; set(k, l);
  };
  return (
    <div className="row">
      <div className="lbl" id={`${k}-lbl`}>{label}</div>
      <ul role="listbox" aria-labelledby={`${k}-lbl`} tabIndex={0} className="lbox">
        {list.map((o, i) => <li key={o} role="option" aria-selected={cur === o} className={cur === o ? "hi" : ""} onClick={() => setCur(o)}>{i + 1}. {o}</li>)}
      </ul>
      <button type="button" disabled={!cur} onClick={() => move(-1)}>Move up</button>
      <button type="button" disabled={!cur} onClick={() => move(1)}>Move down</button>
    </div>
  );
}

export const ENTRYFORM_INITIAL = { ef_work: IMPORTED_WORK, ef_degree: IMPORTED_DEGREE, ef_languages: SAVED_LANGS };

const ABOUT_REQUIRED = ["ef_first", "ef_last", "ef_email", "ef_mobile", "ef_gender", "ef_dob", "ef_nationality", "ef_qual_level",
  "ef_programme", "ef_grad", "ef_university", "ef_portfolio", "ef_auth", "ef_sponsor", "ef_address", "ef_years", "ef_ctc",
  "ef_cities", "ef_summary", "ef_start", "ef_week", "ef_slot", "ef_test", "ef_resume", "ef_files", "ef_consent"];
const LAST_REQUIRED = ["ef_cur_line1", "ef_cur_city", "ef_cur_pin", "ef_perm_line1", "ef_perm_city", "ef_perm_pin",
  "address1", "country", "state", "city", "pincode", "ef_edu", "ef_completed", "ef_aadhaar", "ef_night", "ef_certify"];

// Every plain HTML control a form can hold, as one "About you" step.
function About({ onNext }) {
  return (
    <>
      <h3>About you</h3>
      <Text k="ef_first" label="First name" required />
      <Text k="ef_middle" label="Middle name" />
      <Text k="ef_last" label="Last name" required />
      <Text k="ef_email" label="Email address" type="email" required />
      <Input k="ef_mobile" label="Mobile number (10 digits)" type="tel" pattern="[0-9]{10}" required />
      <Radios k="ef_gender" label="Gender" required options={["Male", "Female", "Non-binary", "Prefer not to say"]} />
      <Input k="ef_dob" label="Date of birth" type="date" required />
      <Input k="ef_nationality" label="Nationality" type="text" list="nats" required />
      <datalist id="nats">{NATIONALITIES.map((n) => <option key={n} value={n} />)}</datalist>
      <Editable k="ef_address" label="Full postal address" required />
      <h3>Education and eligibility</h3>
      <NativeSelect k="ef_qual_level" label="Highest qualification" required
        options={["High school", "Diploma", "Bachelor's degree", "Master's degree", "PhD"]} />
      <NativeMulti k="ef_programme" label="Degree programme" required groups={[["Undergraduate", ["B.E. / B.Tech", "B.Sc", "BCA"]], ["Postgraduate", ["M.E. / M.Tech", "MBA", "M.Sc"]]]} />
      <Input k="ef_grad" label="Graduation month" type="month" required />
      <SearchPick k="ef_university" label="University" required options={UNIS} />
      <Input k="ef_portfolio" label="Portfolio URL" type="url" required />
      <Radios k="ef_auth" label="Are you legally authorized to work in India?" required options={["Yes", "No"]} />
      <Radios k="ef_sponsor" label="Will you now or in the future require visa sponsorship to work in India?" required options={["Yes", "No"]} />
      <h3>The role</h3>
      <Input k="ef_years" label="Years of professional experience" type="range" min="0" max="10" step="1" defaultValue={5} required />
      <Input k="ef_ctc" label="Expected annual CTC (in LPA)" type="number" min="0" step="0.5" required />
      <NativeMulti k="ef_cities" label="Which of these cities could you work in? (select all that apply)" required options={["Bengaluru", "Chennai", "Hyderabad", "Pune"]} />
      <Counted k="ef_summary" label="Summarise your most recent internship" max={150} required />
      <h3>Scheduling</h3>
      <DateP k="ef_start" label="Earliest start date" required />
      <Input k="ef_week" label="Week you can start (only next week is open)" type="week" required />
      <Input k="ef_slot" label="Interview slot (only 10:00 AM is available)" type="time" required />
      <Input k="ef_test" label="Online test (only 1 December 2026 at 10:00 AM is open)" type="datetime-local" required />
      <h3>Documents</h3>
      <File k="ef_resume" label="Resume / CV" required />
      <MultiFile k="ef_files" label="Supporting documents (resume and any certificates)" required />
      <Text k="ef_cover" label="Cover letter (optional)" textarea />
      <Check k="ef_alerts" label="Send me job alerts and news from Acme Robotics" />
      <HiddenCheck k="ef_consent" before="I have read and agree to the " link="Privacy Notice" required />
      <div className="actions"><button type="reset" onClick={() => { forget(); location.reload(); }}>Clear form</button></div>
      <Actions required={ABOUT_REQUIRED} onNext={onNext} />
    </>
  );
}

export function Entryform() {
  const { fields, set, meta, setMeta } = useForm();
  const step2 = () => {
    const errors = [];
    if ((fields.ef_work || []).some(workProblem)) errors.push("ef_work");
    if (!(fields.ef_school || []).length) errors.push("ef_school");
    setMeta((m) => ({ ...m, errors, step: errors.length ? 2 : 3 }));
    if (!errors.length) window.scrollTo(0, 0);
  };
  return (
    <div>
      <Shell steps={3}>
        {meta.step === 1 && <About onNext={() => setMeta((m) => ({ ...m, errors: [], step: 2 }))} />}
        {meta.step === 2 && (
          <>
            <h3>My Experience</h3>
            <p className="hint">We filled this step from your resume. Check every entry.</p>
            <h3>Work Experience</h3>
            <WorkRows />
            <h3>Education</h3>
            <DegreeCards />
            <SchoolGrid />
            <h3>Languages</h3>
            <LanguageTable />
            <h3>Skills</h3>
            <SkillTree />
            <div className="actions">
              {meta.errors.length > 0 && <div className="summary" role="alert">
                Please fix: {meta.errors.map((k) => ({ ef_work: "Work Experience", ef_school: "Class X and Class XII marks" }[k])).join(", ")}.</div>}
              <button type="button" onClick={() => setMeta((m) => ({ ...m, errors: [], step: 1 }))}>Back</button>
              <button type="button" className="primary" onClick={step2}>Save and Continue</button>
            </div>
          </>
        )}
        {meta.step === 3 && (
          <>
            <h3>Addresses</h3>
            <AddressGroup p="ef_cur" legend="Current address" />
            <AddressGroup p="ef_perm" legend="Permanent address" />
            <h3>Address for correspondence</h3>
            <AddressBlock />
            <h3>Highest education</h3>
            <EducationDialog k="ef_edu" />
            <h3>Preferences</h3>
            <Rank k="ef_rank" label="Rank these locations in order of your preference (select one, then move it)"
              start={["Mumbai", "Bengaluru", "Hyderabad", "Chennai", "Pune"]} />
            <h3>Eligibility</h3>
            <NativeSelect k="ef_completed" label="Highest completed degree" required options={["High school", "Master's degree", "Doctorate"]} />
            <Text k="ef_aadhaar" label="Aadhaar number (12 digits)" required />
            <Radios k="ef_night" label="This role works rotating night shifts. Are you willing to work them?" required options={["Yes", "No"]} />
            <div className="row"><label className="inline"><input type="checkbox" id="ef_certify" checked={!!fields.ef_certify}
              onChange={(e) => set("ef_certify", e.target.checked)} /> I certify that the information in this application is true*</label></div>
            <div className="actions">
              {meta.errors.length > 0 && <div className="summary" role="alert">Please complete every required question.</div>}
              <button type="button" onClick={() => setMeta((m) => ({ ...m, errors: [], step: 2 }))}>Back</button>
              <button type="button" className="primary" onClick={() => {
                const errors = validate(fields, LAST_REQUIRED);
                setMeta((m) => ({ ...m, errors, submitted: !errors.length }));
              }}>Submit application</button>
            </div>
          </>
        )}
      </Shell>
    </div>
  );
}
