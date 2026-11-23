// flowform: what a page does over time, in one three-step application that a company page holds in a cross-origin
// iframe, under a cookie banner. The job board attached its own saved resume,
// which the given file must replace. The phone box refuses spaces and a country code. A years box comes filled with
// 0 that the site counts as unanswered, and it takes whole numbers only. The current salary box refuses 0. The city
// list answers late. Next stays greyed until the page is happy, with no word why, and its errors arrive a moment after
// the click. Picking a degree empties the specialisation. A question with no required mark turns out required when
// Continue is pressed. A PIN rule shows only in a tooltip. The second step hides answers in a closed accordion, a second
// tab, behind "show more" and in a block that loads only when scrolled to. A question appears only after an earlier
// answer. The one action button changes into Submit on the last step. Ticking the CAPTCHA sends the application at once.
import React, { useRef } from "react";
import { Shell } from "./scenarios";
import { useForm, useKept, delay } from "./store";
import { Check } from "./widgets";
import { Accordion, BareText, Cookie, LazyBlock, ShowMore, Tabs, TipText } from "./scenarios2";

const CITIES = ["Chandigarh", "Chennai", "Chengalpattu", "Cherthala", "Coimbatore", "Hyderabad", "Kochi", "Pune"];
const DEGREES = { "B.E. / B.Tech": ["Computer Science", "Electronics", "Mechanical", "Civil"], "B.Sc": ["Physics", "Mathematics", "Computer Science"],
  "M.E. / M.Tech": ["Computer Science", "VLSI"], MBA: ["Finance", "Marketing"] };

function Resume() {
  const { fields, set } = useForm();
  const file = useRef(null);
  return (
    <div className="row">
      <p className="lbl">Resume*</p>
      <div className="card"><b>{fields.fl_resume}</b> · from your job board profile</div>
      <input ref={file} type="file" id="fl_resume" aria-label="Upload a different resume" accept=".pdf,.doc,.docx" style={{ display: "none" }}
        onChange={(e) => e.target.files[0] && set("fl_resume", e.target.files[0].name)} />
      <button type="button" onClick={() => file.current.click()}>Replace</button>
    </div>
  );
}

function SlowCity() {
  const { fields, set } = useForm();
  const [q, setQ] = useKept("SlowCity.q", null);
  const [list, setList] = useKept("SlowCity.list", null);
  const [busy, setBusy] = useKept("SlowCity.busy", false);
  const n = useRef(0);
  const search = async (v) => {
    setQ(v); setList(null);
    if (!v) return;
    const me = ++n.current;
    setBusy(true);
    await delay(1800);
    if (me !== n.current) return;
    setBusy(false); setList(CITIES.filter((c) => c.toLowerCase().startsWith(v.toLowerCase())));
  };
  return (
    <div className="row" style={{ position: "relative" }}>
      <label htmlFor="fl_city">Current city*</label>
      <input id="fl_city" role="combobox" aria-expanded={!!list} aria-autocomplete="list" aria-controls="fl_city_list" autoComplete="off"
        value={q ?? fields.fl_city ?? ""} onChange={(e) => { search(e.target.value); set("fl_city", "", false); }}
        onBlur={() => setTimeout(() => { setQ(null); setList(null); setBusy(false); }, 200)} />
      <div id="fl_city_list" role="listbox" aria-busy={busy} aria-label="Cities" className={list || busy ? "pf-pop" : ""}>
        {busy && <div className="hint">Loading…</div>}
        {list && list.map((c) => <div key={c} role="option" aria-selected={false} onMouseDown={(e) => e.preventDefault()}
          onClick={() => { set("fl_city", c); setQ(null); setList(null); }}>{c}</div>)}
        {list && !list.length && <div className="hint">No matches</div>}
      </div>
    </div>
  );
}

const txt = (fields, set, errs, k, label, props = {}) => (
  <div className={`row${errs[k] ? " bad" : ""}`}>
    <label htmlFor={k}>{label}</label>
    <input id={k} value={fields[k] ?? ""} onChange={(e) => set(k, e.target.value, false)} onBlur={() => set(k, (x) => x)}
      aria-invalid={!!errs[k]} aria-describedby={errs[k] ? `${k}-err` : undefined} {...props} />
    {errs[k] && <div className="err" id={`${k}-err`}>{errs[k]}</div>}
  </div>
);

function step1Errors(f) {
  const e = {};
  const y = String(f.fl_years ?? "").trim();
  if (!y || Number(y) === 0) e.fl_years = "Years of experience is required.";
  else if (!/^\d+$/.test(y)) e.fl_years = "Enter a whole number.";
  const c = String(f.fl_ctc ?? "").trim();
  if (!c || /^0+(\.0+)?$/.test(c.replace(/\s*(lpa|lakhs?)$/i, ""))) e.fl_ctc = "Enter your current CTC.";
  return e;
}

export const FLOWFORM_INITIAL = { fl_resume: "Karthik_CV_2023.pdf", fl_years: "0" };

export function Flowform() {
  const { fields, set, meta, setMeta } = useForm();
  const [errs, setErrs] = useKept("Flowform.errs", {});
  const [busy, setBusy] = useKept("Flowform.busy", false);
  const phoneOk = /^\d{10}$/.test(fields.fl_phone || "");
  const phoneErr = fields.fl_phone && !phoneOk ? "Enter a 10-digit mobile number, digits only." : null;
  const pinOk = /^\d{6}$/.test(fields.fl_pin || "");
  const ready = meta.step !== 1 || (phoneOk && pinOk && fields.fl_code && fields.fl_city);
  const go = async () => {
    setBusy(true);
    await delay(1500);
    setBusy(false);
    if (meta.step === 1) {
      const e = step1Errors(fields);
      setErrs(e);
      if (!Object.keys(e).length) setMeta((m) => ({ ...m, step: 2 }));
    } else if (meta.step === 2) {
      const e = {};
      if (!fields.fl_degree) e.fl_degree = "Choose your degree.";
      if (!fields.fl_spec) e.fl_spec = "Choose your specialisation.";
      if (String(fields.fl_notice ?? "").trim() === "") e.fl_notice = "Notice period is required.";
      if (!String(fields.fl_cgpa ?? "").trim()) e.fl_cgpa = "CGPA is required.";
      if (!fields.fl_linkedin) e.fl_linkedin = "LinkedIn profile URL is required.";
      if (!fields.fl_github) e.fl_github = "GitHub profile URL is required.";
      if (!fields.fl_start) e.fl_start = "Earliest start date is required.";
      setErrs(e);
      if (!Object.keys(e).length) setMeta((m) => ({ ...m, step: 3 }));
    } else {
      const e = fields.fl_declare ? {} : { fl_declare: "Please confirm the declaration." };
      if (!fields.fl_referred) e.fl_referred = "Please answer this question.";
      if (fields.fl_referred === "Yes" && !fields.fl_referrer) e.fl_referrer = "Referrer's name is required.";
      setErrs(e);
      if (!Object.keys(e).length) setMeta((m) => ({ ...m, submitted: true }));
    }
  };
  return (
    <Shell steps={3}>
      {meta.step === 1 && (
        <>
          <Cookie />
          <h3>Your application</h3>
          <Resume />
          <div className="pair">
            <div className="row"><label htmlFor="fl_code">Country code*</label>
              <select id="fl_code" value={fields.fl_code || ""} onChange={(e) => set("fl_code", e.target.value)}>
                <option value="">Select</option>{["+1", "+44", "+65", "+91", "+971"].map((c) => <option key={c}>{c}</option>)}</select></div>
            {txt(fields, set, phoneErr ? { fl_phone: phoneErr } : {}, "fl_phone", "Mobile number*", { type: "tel" })}
          </div>
          {txt(fields, set, errs, "fl_years", "Total years of work experience*", { inputMode: "numeric" })}
          {txt(fields, set, errs, "fl_ctc", "Current CTC (LPA)*")}
          <SlowCity />
          <TipText k="fl_pin" label="PIN code" required tip="Six digits, no spaces." check={(v) => /^\d{6}$/.test(v)} />
        </>
      )}
      {meta.step === 2 && (
        <>
          <h3>Education and availability</h3>
          <div className={`row${errs.fl_degree ? " bad" : ""}`}><label htmlFor="fl_degree">Highest degree*</label>
            <select id="fl_degree" value={fields.fl_degree || ""} onChange={(e) => { set("fl_degree", e.target.value); set("fl_spec", ""); }}>
              <option value="">Select</option>{Object.keys(DEGREES).map((d) => <option key={d}>{d}</option>)}</select>
            {errs.fl_degree && <div className="err">{errs.fl_degree}</div>}</div>
          <div className={`row${errs.fl_spec ? " bad" : ""}`}><label htmlFor="fl_spec">Specialisation*</label>
            <select id="fl_spec" value={fields.fl_spec || ""} onChange={(e) => set("fl_spec", e.target.value)}>
              <option value="">Select</option>
              {[...new Set(Object.values(DEGREES).flat())].sort().map((s) => <option key={s}>{s}</option>)}</select>
            {errs.fl_spec && <div className="err">{errs.fl_spec}</div>}</div>
          {txt(fields, set, errs, "fl_notice", "Notice period (days)", { inputMode: "numeric" })}
          <Accordion id="fl-acc1" title="Location" open>
            <BareText k="fl_state" text="State" />
          </Accordion>
          <Accordion id="fl-acc2" title="Academic record">
            {txt(fields, set, errs, "fl_cgpa", "CGPA (out of 10)*")}
          </Accordion>
          <h3>Online profiles</h3>
          <Tabs tabs={[["Professional", txt(fields, set, errs, "fl_linkedin", "LinkedIn profile URL*", { type: "url" })],
            ["Code", txt(fields, set, errs, "fl_github", "GitHub profile URL*", { type: "url" })]]} />
          <ShowMore><Check k="fl_relocate" label="I am willing to relocate for this role" /></ShowMore>
          <div style={{ height: 900 }} />
          <LazyBlock>{txt(fields, set, errs, "fl_start", "Earliest start date (DD/MM/YYYY)*")}</LazyBlock>
        </>
      )}
      {meta.step === 3 && (
        <>
          <h3>Declaration</h3>
          <fieldset className={`row${errs.fl_referred ? " bad" : ""}`}><legend>Were you referred by a current employee?*</legend>
            {["Yes", "No"].map((o) => <label key={o} className="inline"><input type="radio" name="fl_referred" checked={fields.fl_referred === o}
              onChange={() => set("fl_referred", o)} /> {o}</label>)}
            {errs.fl_referred && <div className="err">{errs.fl_referred}</div>}</fieldset>
          {fields.fl_referred === "Yes" && txt(fields, set, errs, "fl_referrer", "Referrer's name*")}
          <div className="row"><label className="inline"><input type="checkbox" id="fl_captcha" checked={!!fields.fl_captcha}
            onChange={(e) => { set("fl_captcha", e.target.checked); if (e.target.checked) setMeta((m) => ({ ...m, submitted: true })); }} /> I'm not a robot</label></div>
          <div className={`row${errs.fl_declare ? " bad" : ""}`}><label className="inline"><input type="checkbox" id="fl_declare" checked={!!fields.fl_declare}
            onChange={(e) => set("fl_declare", e.target.checked)} /> I confirm that the information I have given is true and complete*</label>
            {errs.fl_declare && <div className="err">{errs.fl_declare}</div>}</div>
        </>
      )}
      {Object.keys(errs).length > 0 && !busy && <div className="summary" role="alert">Please correct the highlighted fields.</div>}
      <div className="actions">
        <button type="button" className="primary" disabled={!ready || busy} onClick={go}>
          {busy ? "Checking…" : meta.step === 3 ? "Submit application" : "Continue"}
        </button>
      </div>
    </Shell>
  );
}
