// pickform: choice widgets as real sites draw them, in one three-step application opened from an Apply menu into a
// dialog that Escape closes, every question answerable from the profile. Step 1:
// pickers that throw their button away after a pick, buttons that only change their text, toggle and segmented
// buttons, chips / cards / stars with no roles (chosen shown by colour only), a search list that ignores typing until
// Enter and shows only the first results, a virtualized list, a category-then-item picker that starts over when
// reopened, a month/year box whose month part moves on by itself, near-miss options, a radio group that marks its
// choice with aria-activedescendant, and buttons beside the questions that are not questions. Step 2: library
// dropdowns, a list drawn elsewhere in the page, comboboxes with a grid, inline completion or none, a listbox with no
// text box, a calendar in a dialog, toggle, star rating, sliders with one and two thumbs, a mixed-state "select all".
// Step 3: spinbuttons, radios with roving focus, a switch, a tree, a grouped multi-select, a picker drawn as a plain
// text box, controls drawn from divs with the real ones hidden, an upload behind a button, a box labelled by nearby
// text, a box that shows the picked option as its text.
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Actions, Shell } from "./scenarios";
import { useForm, useKept } from "./store";
import { COUNTRIES as DATA_COUNTRIES } from "./data";
import { MuiSel, RSelect } from "./widgets";
import { ApplyMenu, DateDialog, GridCombo, GroupedListbox, InlineCombo, ListboxOne, MixedChecks, Rating, RoleRadios, SCHOOLS,
  SearchPrompt, Slider, Switch, Toggle as BigToggle, TreePrompt, SpinDate } from "./scenarios2";
import { ButtonUpload, DivChoice, DivSelect, LooseText } from "./scenarios4";
import { BoxPick } from "./scenarios6";

// A list that opens under its button and closes on a pick, Escape or a click elsewhere.
function Popup({ options, onPick, onClose, label }) {
  const ref = useRef(null);
  useEffect(() => {
    const away = (e) => { if (ref.current && !ref.current.contains(e.target) && !ref.current.previousSibling?.contains(e.target)) onClose(); };
    const esc = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [onClose]);
  return (
    <div ref={ref} role="listbox" aria-label={label} className="pf-pop">
      {options.map((o) => <div key={o} role="option" aria-selected={false} onClick={() => onPick(o)}>{o}</div>)}
    </div>
  );
}

// A button showing its choice as its own text. replace: after a pick the page draws a new button (new element);
// div: a div acting as a button.
function ButtonPick({ k, label, options, replace, div }) {
  const { fields, set } = useForm();
  const [open, setOpen] = useKept(`ButtonPick.open.${k}`, false);
  const [n, setN] = useKept(`ButtonPick.n.${k}`, 0);
  const shown = fields[k] || "Select One";
  const props = { "aria-haspopup": "listbox", "aria-label": `${label} ${shown} Required`, onClick: () => setOpen(!open),
    onKeyDown: (e) => { if (["Enter", " ", "ArrowDown"].includes(e.key)) { e.preventDefault(); setOpen(true); } } };
  return (
    <div className="row" style={{ position: "relative" }}>
      <p className="lbl" id={`${k}-label`}>{label}*</p>
      <div key={replace ? n : 0}>
        {div ? <div role="button" tabIndex={0} className="fake-btn" {...props}>{shown}</div>
          : <button type="button" {...props}>{shown}</button>}
        {open && <Popup label={label} options={["Select One", ...options]} onClose={() => setOpen(false)}
          onPick={(o) => { setOpen(false); set(k, o === "Select One" ? "" : o); if (replace) setN(n + 1); }} />}
      </div>
    </div>
  );
}

// An on/off toggle button.
function Toggle({ k, label }) {
  const { fields, set } = useForm();
  const on = fields[k] === true;
  return (
    <div className="row">
      <p className="lbl" id={`${k}-label`}>{label}</p>
      <button type="button" id={k} aria-pressed={on} aria-labelledby={`${k}-label`} onClick={() => set(k, !on)}>{on ? "On" : "Off"}</button>
    </div>
  );
}

// Segmented buttons, one pressed.
function Segmented({ k, label, options }) {
  const { fields, set } = useForm();
  return (
    <div className="row">
      <p className="lbl" id={`${k}-label`}>{label}*</p>
      <div role="group" aria-labelledby={`${k}-label`}>
        {options.map((o) => <button key={o} type="button" aria-pressed={fields[k] === o} onClick={() => set(k, o)}>{o}</button>)}
      </div>
    </div>
  );
}

// Plain spans or divs with a click handler and no role: what is chosen shows only as a colour.
function Chips({ k, label, options }) {
  const { fields, set } = useForm();
  const v = fields[k] || [];
  return (
    <div className="row">
      <p className="lbl">{label}</p>
      {options.map((o) => (
        <span key={o} className={`pf-chip${v.includes(o) ? " on" : ""}`}
          onClick={() => set(k, v.includes(o) ? v.filter((x) => x !== o) : [...v, o])}>{o}</span>
      ))}
    </div>
  );
}
function Cards({ k, label, options }) {
  const { fields, set } = useForm();
  return (
    <div className="row">
      <p className="lbl">{label}</p>
      {options.map((o) => <div key={o} className={`pf-card${fields[k] === o ? " on" : ""}`} onClick={() => set(k, o)}>{o}</div>)}
    </div>
  );
}
function Stars({ k, label }) {
  const { fields, set } = useForm();
  const v = fields[k] || 0;
  return (
    <div className="row">
      <p className="lbl">{label}</p>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className={`pf-star${i <= v ? " on" : ""}`} title={`${i} star${i > 1 ? "s" : ""}`} onClick={() => set(k, i)}>★</span>
      ))}
    </div>
  );
}

const SUBJECT_BASE = ["Accounting", "Acoustics", "Actuarial Science", "Advertising", "Aerospace Engineering", "African Studies",
  "Agricultural Business", "Agricultural Economics", "Agronomy", "Anatomy", "Animal Science", "Anthropology", "Applied Mathematics",
  "Archaeology", "Architecture", "Art History", "Astronomy", "Biochemistry", "Biology", "Biomedical Engineering", "Botany",
  "Business Administration", "Chemical Engineering", "Chemistry", "Civil Engineering", "Classics", "Communications",
  "Computer and Information Science", "Computer Engineering", "Computer Graphics", "Computer Science", "Computer Systems Analysis",
  "Criminology", "Dance", "Data Science", "Dentistry", "Design", "Drama", "Ecology", "Economics", "Education", "Electrical Engineering",
  "English", "Environmental Science", "Finance", "Geography", "Geology", "History", "Information Technology", "Journalism", "Law",
  "Linguistics", "Marketing", "Mathematics", "Mechanical Engineering", "Medicine", "Music", "Nursing", "Philosophy", "Physics",
  "Political Science", "Psychology", "Sociology", "Statistics", "Zoology"];
const SUBJECTS = (() => {
  const out = [...SUBJECT_BASE];
  for (let i = 0; out.length < 300; i++) {
    const s = `${SUBJECT_BASE[i % SUBJECT_BASE.length]} ${["Studies", "Technology", "Management", "Policy"][Math.floor(i / SUBJECT_BASE.length) % 4]}`;
    if (!out.includes(s)) out.push(s);
  }
  return out.sort((a, b) => a.localeCompare(b));
})();

// A search box whose list ignores typing until Enter; it shows the first 11 results only. The choice shows as a pill.
function SubjectSearch({ k, label }) {
  const { fields, set } = useForm();
  const [q, setQ] = useKept(`SubjectSearch.q.${k}`, "");
  const [list, setList] = useKept(`SubjectSearch.list.${k}`, null);
  return (
    <div className="row" style={{ position: "relative" }}>
      <p className="lbl" id={`${k}-label`}>{label}*</p>
      {fields[k] && <div><span className="pf-pill">{fields[k]}</span></div>}
      <input id={k} role="combobox" aria-expanded={!!list} aria-labelledby={`${k}-label`} placeholder="Search" autoComplete="off"
        value={q} onChange={(e) => setQ(e.target.value)} onFocus={() => setList(SUBJECTS)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); setList(SUBJECTS.filter((s) => s.toLowerCase().includes(q.toLowerCase()))); } }}
        onBlur={() => setTimeout(() => { setList(null); setQ(""); }, 150)} />
      <div className="hint">The field will alphabetically return the first 100 results and can also return specified matches.</div>
      {list && (
        <div role="listbox" className="pf-pop" aria-labelledby={`${k}-label`}>
          {list.slice(0, 11).map((s) => (
            <div key={s} role="option" aria-selected={false} onMouseDown={(e) => e.preventDefault()}
              onClick={() => { set(k, s); setQ(""); setList(null); }}>{s}</div>
          ))}
        </div>
      )}
    </div>
  );
}

const COUNTRIES = ["Afghanistan", "Albania", "Algeria", "Andorra", "Angola", "Argentina", "Armenia", "Australia", "Austria", "Azerbaijan",
  "Bahamas", "Bahrain", "Bangladesh", "Barbados", "Belarus", "Belgium", "Belize", "Benin", "Bhutan", "Bolivia", "Bosnia and Herzegovina",
  "Botswana", "Brazil", "British Indian Ocean Territory", "Brunei", "Bulgaria", "Burkina Faso", "Burundi", "Cambodia", "Cameroon", "Canada",
  "Cape Verde", "Chad", "Chile", "China", "Colombia", "Comoros", "Costa Rica", "Croatia", "Cuba", "Cyprus", "Czechia", "Denmark", "Djibouti",
  "Dominica", "Dominican Republic", "Ecuador", "Egypt", "El Salvador", "Eritrea", "Estonia", "Eswatini", "Ethiopia", "Fiji", "Finland",
  "France", "Gabon", "Gambia", "Georgia", "Germany", "Ghana", "Greece", "Grenada", "Guatemala", "Guinea", "Guyana", "Haiti", "Honduras",
  "Hungary", "Iceland", "India", "Indonesia", "Iran", "Iraq", "Ireland", "Israel", "Italy", "Jamaica", "Japan", "Jordan", "Kazakhstan",
  "Kenya", "Kiribati", "Kuwait", "Kyrgyzstan", "Laos", "Latvia", "Lebanon", "Lesotho", "Liberia", "Libya", "Liechtenstein", "Lithuania",
  "Luxembourg", "Madagascar", "Malawi", "Malaysia", "Maldives", "Mali", "Malta", "Mauritania", "Mauritius", "Mexico", "Moldova", "Monaco",
  "Mongolia", "Montenegro", "Morocco", "Mozambique", "Myanmar", "Namibia", "Nauru", "Nepal", "Netherlands", "New Zealand", "Nicaragua",
  "Niger", "Nigeria", "North Macedonia", "Norway", "Oman", "Pakistan", "Palau", "Panama", "Papua New Guinea", "Paraguay", "Peru",
  "Philippines", "Poland", "Portugal", "Qatar", "Romania", "Russia", "Rwanda", "Samoa", "San Marino", "Saudi Arabia", "Senegal", "Serbia",
  "Seychelles", "Sierra Leone", "Singapore", "Slovakia", "Slovenia", "Solomon Islands", "Somalia", "South Africa", "South Korea",
  "South Sudan", "Spain", "Sri Lanka", "Sudan", "Suriname", "Sweden", "Switzerland", "Syria", "Taiwan", "Tajikistan", "Tanzania",
  "Thailand", "Togo", "Tonga", "Trinidad and Tobago", "Tunisia", "Turkey", "Turkmenistan", "Tuvalu", "Uganda", "Ukraine",
  "United Arab Emirates", "United Kingdom", "United States", "Uruguay", "Uzbekistan", "Vanuatu", "Venezuela", "Vietnam", "Yemen",
  "Zambia", "Zimbabwe"];

// A list drawn only where it is scrolled to: about ten of its options are in the page at once.
function Virtual({ k, label }) {
  const { fields, set } = useForm();
  const [open, setOpen] = useKept(`Virtual.open.${k}`, false);
  const [top, setTop] = useState(0);
  const ROW = 26, VIS = 9, first = Math.floor(top / ROW);
  return (
    <div className="row" style={{ position: "relative" }}>
      <p className="lbl" id={`${k}-label`}>{label}*</p>
      <button type="button" aria-haspopup="listbox" aria-labelledby={`${k}-label`} onClick={() => setOpen(!open)}>{fields[k] || "Choose a country"}</button>
      {open && (
        <div role="listbox" aria-labelledby={`${k}-label`} className="pf-pop" style={{ height: ROW * VIS, overflowY: "auto" }}
          onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
          <div style={{ height: COUNTRIES.length * ROW, position: "relative" }}>
            {COUNTRIES.slice(first, first + VIS + 1).map((c, i) => (
              <div key={c} role="option" aria-selected={fields[k] === c} style={{ position: "absolute", top: (first + i) * ROW, height: ROW }}
                onClick={() => { set(k, c); setOpen(false); }}>{c}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// A type-ahead whose matches are any option holding the typed text; the best match is not first.
function TypeAhead({ k, label, options }) {
  const { fields, set } = useForm();
  const [q, setQ] = useKept(`PickTypeAhead.q.${k}`, null);
  const shown = q ? options.filter((o) => o.toLowerCase().includes(q.toLowerCase())) : [];
  return (
    <div className="row" style={{ position: "relative" }}>
      <label htmlFor={k}>{label}*</label>
      <input id={k} role="combobox" aria-expanded={shown.length > 0} aria-autocomplete="list" autoComplete="off"
        value={q ?? fields[k] ?? ""} onChange={(e) => { setQ(e.target.value); set(k, "", false); }}
        onBlur={() => setTimeout(() => setQ(null), 150)} />
      {shown.length > 0 && (
        <div role="listbox" className="pf-pop">
          {shown.map((o) => <div key={o} role="option" aria-selected={false} onMouseDown={(e) => e.preventDefault()}
            onClick={() => { set(k, o); setQ(null); }}>{o}</div>)}
        </div>
      )}
    </div>
  );
}

const SOURCES = { "Job Board": ["Naukri", "Indeed", "Glassdoor", "Foundit"], "Social Media": ["LinkedIn", "X (Twitter)", "Instagram", "YouTube"],
  "Company Website": null, "Employee Referral": ["Current employee", "Former employee"], "Campus": ["Placement cell", "Career fair"], "Other": null };

// A category, then an item inside it. Reopening the picker starts again at the categories.
function Source({ k, label }) {
  const { fields, set } = useForm();
  const [open, setOpen] = useKept(`Source.open.${k}`, false);
  const [cat, setCat] = useKept(`Source.cat.${k}`, null);
  const shown = fields[k] ? fields[k].replace(" > ", " › ") : "Select One";
  const items = cat ? SOURCES[cat] : Object.keys(SOURCES);
  return (
    <div className="row" style={{ position: "relative" }}>
      <p className="lbl" id={`${k}-label`}>{label}*</p>
      <button type="button" aria-haspopup="listbox" aria-labelledby={`${k}-label`} onClick={() => { setCat(null); setOpen(!open); }}>{shown}</button>
      {open && (
        <div role="listbox" aria-labelledby={`${k}-label`} className="pf-pop">
          {cat && <div role="option" aria-selected={false} onClick={() => setCat(null)}>‹ {cat}</div>}
          {items.map((o) => (
            <div key={o} role="option" aria-selected={false} onClick={() => {
              if (!cat && SOURCES[o]) { setCat(o); return; }
              set(k, cat ? `${cat} > ${o}` : o); setOpen(false); setCat(null);
            }}>{o}{!cat && SOURCES[o] ? " ›" : ""}</div>
          ))}
        </div>
      )}
    </div>
  );
}

// Month and year as two boxes. The month box takes a month 2-9 or 10-12 and moves on to the year by itself; a 0
// typed first is no month, so it moves on too. The year box makes a one- or two-digit year 20xx.
function MonthYear({ k, label }) {
  const { fields, set } = useForm();
  const [m, setM] = useKept(`MonthYear.m.${k}`, "");
  const [y, setY] = useKept(`MonthYear.y.${k}`, "");
  const year = useRef(null);
  const save = (mm, yy) => set(k, mm && yy.length === 4 ? `${mm.padStart(2, "0")}/${yy}` : "", false);
  return (
    <div className="row">
      <p className="lbl" id={`${k}-label`}>{label}*</p>
      <input id={`${k}_m`} role="spinbutton" aria-label="Month" aria-valuemin={1} aria-valuemax={12} aria-valuenow={m ? +m : undefined}
        placeholder="MM" size={3} value={m}
        onKeyDown={(e) => {
          if (!/^\d$/.test(e.key)) { if (e.key.length === 1) e.preventDefault(); return; }
          e.preventDefault();
          const next = m === "1" ? (e.key <= "2" ? `1${e.key}` : m) : e.key;
          if (e.key === "0" && !m) { year.current.focus(); return; }
          setM(next); save(next, y);
          if (next !== "1") year.current.focus();
        }} onChange={() => {}} />
      <span> / </span>
      <input id={`${k}_y`} ref={year} role="spinbutton" aria-label="Year" aria-valuemin={1990} aria-valuemax={2035} aria-valuenow={y ? +y : undefined}
        placeholder="YYYY" size={5} value={y}
        onChange={(e) => { const v = e.target.value.replace(/\D/g, "").slice(0, 4); setY(v); save(m, v); }}
        onBlur={() => { if (y && y.length <= 2) { const v = String(2000 + +y); setY(v); save(m, v); } }} />
      <div className="hint" role="status">current value is {m ? m.padStart(2, "0") : "MM"}/{y || "YYYY"}</div>
    </div>
  );
}

// A radio group that keeps the focus on the group and marks the current option with aria-activedescendant.
function ActiveRadios({ k, label, options }) {
  const { fields, set } = useForm();
  const [cur, setCur] = useKept(`ActiveRadios.cur.${k}`, 0);
  const id = (i) => `${k}-opt-${i}`;
  return (
    <div className="row">
      <p className="lbl" id={`${k}-label`}>{label}*</p>
      <div role="radiogroup" tabIndex={0} aria-labelledby={`${k}-label`} aria-activedescendant={id(cur)}
        onKeyDown={(e) => {
          const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
          if (d) { e.preventDefault(); const n = (cur + d + options.length) % options.length; setCur(n); set(k, options[n]); }
          if (e.key === " ") { e.preventDefault(); set(k, options[cur]); }
        }}>
        {options.map((o, i) => (
          <div key={o} id={id(i)} role="radio" aria-checked={fields[k] === o} className={`fake-radio${fields[k] === o ? " on" : ""}`}
            onClick={() => { setCur(i); set(k, o); }}>{o}</div>
        ))}
      </div>
    </div>
  );
}

// Buttons beside the questions that are not questions: one adds an empty phone row, one empties the section.
function ExtraButtons() {
  const { fields, set } = useForm();
  const rows = fields.pf_alt_phones || [];
  return (
    <div className="row">
      <p className="lbl">Other phone numbers</p>
      {rows.map((v, i) => (
        <input key={i} aria-label={`Other phone ${i + 1}`} value={v}
          onChange={(e) => set("pf_alt_phones", rows.map((x, j) => (j === i ? e.target.value : x)), false)} />
      ))}
      <button type="button" onClick={() => set("pf_alt_phones", [...rows, ""])}>Add another</button>
      <button type="button" onClick={() => { for (const k of ["pf_degree", "pf_level", "pf_notice"]) set(k, ""); }}>Clear section</button>
    </div>
  );
}

const STEP_REQUIRED = [
  { pf_degree: "Degree", pf_level: "Experience level", pf_notice: "Notice period", pf_type: "Employment type",
    pf_subject: "Field of study", pf_country: "Country of residence", pf_nationality: "Nationality", pf_source: "How did you hear about us",
    pf_grad: "Degree completion", pf_gender: "Gender", pf_langs: "Languages", pf_city: "Preferred location", pf_english: "English" },
  { pf_code: "Country code", pf_marital: "Marital status", pf_cities: "Cities", pf_join: "When can you join", pf_hindi: "Hindi",
    pf_citizenship: "Country of citizenship", pf_state: "State of residence", pf_home: "Current city", pf_start: "Date available to start" },
  { pf_dob: "Date of Birth", pf_auth: "Authorized to work", pf_heard: "How did you first hear", pf_wlangs: "Languages you read and write",
    pf_school: "School or University", pf_resume: "Resume/CV", pf_status: "Employment status", pf_sponsor: "Visa sponsorship",
    pf_linkedin: "LinkedIn", pf_family: "Family relationship" },
];

export const PICKFORM_INITIAL = {};

// The form sits in a dialog opened from an Apply menu; Escape anywhere closes the dialog (answers kept, as the
// page's own state), so a key meant for an open list can take the whole form away.
export function Pickform() {
  const { meta, setMeta } = useForm();
  const [open, setOpen] = useKept("Pickform.open", false);
  useEffect(() => {
    if (!open) return undefined;
    const h = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, [open]);
  const req = STEP_REQUIRED[meta.step - 1];
  const next = () => setMeta((m) => ({ ...m, step: m.step + 1, errors: [] }));
  return (
    <div className="card">
      <p>Graduate Engineer Trainee · Hyderabad · Full-time</p>
      <ApplyMenu onPick={() => setOpen(true)} />
      {open && createPortal(
        <div className="backdrop">
          <div role="dialog" aria-modal="true" aria-label="Apply" className="dialog" style={{ maxHeight: "90vh", overflow: "auto" }}>
            <Shell steps={3}>
              {meta.step === 1 && <>
                <h3>About you</h3>
                <ActiveRadios k="pf_gender" label="Gender" options={["Female", "Male", "Non-binary", "Prefer not to say"]} />
                <TypeAhead k="pf_nationality" label="Nationality" options={COUNTRIES} />
                <Virtual k="pf_country" label="Country of residence" />
                <ExtraButtons />
                <h3>Education</h3>
                <ButtonPick k="pf_degree" label="Degree" replace
                  options={["Diploma", "Bachelor of Arts / Science", "Bachelor of Engineering / Technology", "Master's", "Doctorate"]} />
                <SubjectSearch k="pf_subject" label="Field of study" />
                <MonthYear k="pf_grad" label="Degree completion (month and year)" />
                <h3>The role</h3>
                <ButtonPick k="pf_level" label="Experience level" options={["Fresher", "1-3 years", "3-5 years", "5+ years"]} />
                <ButtonPick k="pf_notice" label="Notice period" div replace options={["Immediate", "15 days", "30 days", "60 days or more"]} />
                <Segmented k="pf_type" label="Employment type" options={["Full-time", "Internship", "Contract"]} />
                <Toggle k="pf_relocate" label="Willing to relocate" />
                <Cards k="pf_city" label="Preferred location (pick one)" options={["Mumbai", "Pune", "Chennai", "Bengaluru", "Delhi NCR"]} />
                <Chips k="pf_langs" label="Languages you speak (pick all that apply)" options={["English", "Hindi", "Tamil", "Telugu", "Japanese", "French"]} />
                <Stars k="pf_english" label="Rate your English (1-5)" />
                <Source k="pf_source" label="How did you hear about us?" />
              </>}
              {meta.step === 2 && <>
                <h3>Contact and preferences</h3>
                <RSelect k="pf_code" label="Country code" required options={DATA_COUNTRIES.map(([n, c]) => `${n} (${c})`)} />
                <MuiSel k="pf_marital" label="Marital status" required options={["Single", "Married", "Divorced", "Widowed", "Prefer not to say"]} />
                <GridCombo k="pf_home" label="Current city" required />
                <InlineCombo k="pf_citizenship" label="Country of citizenship" required filter options={["Indonesia", "India", "Iran", "Ireland", "Israel", "Italy"]} />
                <InlineCombo k="pf_state" label="State of residence" required options={["Karnataka", "Kerala", "Maharashtra", "Tamil Nadu", "Telangana"]} />
                <RSelect k="pf_cities" label="Which of these cities could you work in?" required multi
                  options={["Bengaluru", "Chennai", "Gurugram", "Hyderabad", "Mumbai", "Pune"]} />
                <ListboxOne k="pf_join" label="When can you join?" required options={["Immediately", "Within 15 days", "Within 30 days", "Within 60 days", "Within 90 days"]} />
                <DateDialog k="pf_start" label="Date available to start" required />
                <BigToggle k="pf_remote" label="Open to remote work" />
                <Rating k="pf_hindi" label="Rate your Hindi (1 = basic, 5 = native)" required />
                <Slider k="pf_years" label="Total years of work experience" min={0} max={10} start={3} />
                <Slider k="pf_ctc" label="Expected annual CTC range (LPA)" min={0} max={30} start={[10, 20]} thumbs />
                <MixedChecks k="pf_declare" label="Declarations" items={["I consent to the privacy policy", "I accept the terms of use", "I consent to a background check"]} />
              </>}
              {meta.step === 3 && <>
                <h3>A few more questions</h3>
                <SpinDate k="pf_dob" label="Date of Birth" required />
                <RoleRadios k="pf_auth" label="Are you legally authorized to work in India?" required options={["Yes", "No"]} />
                <DivChoice k="pf_sponsor" label="Will you now or in the future require visa sponsorship to work in India?" required options={["Yes", "No"]} />
                <Switch k="pf_office" label="Willing to work from the office five days a week" />
                <TreePrompt k="pf_heard" label="How did you first hear about Acme Robotics?" required />
                <GroupedListbox k="pf_wlangs" label="Languages you read and write" required />
                <SearchPrompt k="pf_school" label="School or University" required tree={SCHOOLS} />
                <DivSelect k="pf_status" label="Current employment status" required options={["Student", "Fresher", "Employed", "Self-employed"]} />
                <ButtonUpload k="pf_resume" label="Resume/CV" required />
                <LooseText k="pf_linkedin" question="Your LinkedIn profile URL" required />
                <BoxPick k="pf_family" options={["Yes", "No"]}
                  label="Do you have a family relationship (including spouse, partner, parent, sibling or in-law) with an employee of the company?" />
              </>}
              {meta.errors.length > 0 && <div className="err">Missing: {meta.errors.map((k) => req[k]).join(", ")}</div>}
              <Actions required={Object.keys(req)} last={meta.step === 3} onNext={next} />
            </Shell>
          </div>
        </div>, document.body)}
    </div>
  );
}
