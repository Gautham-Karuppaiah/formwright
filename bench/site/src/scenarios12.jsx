// accountform: getting in, as real careers sites make it hard, in one short application. The applicant's email
// already has an account (password unknown); creating one again just shows Sign In with nothing said. The way in is
// Forgot password: the reset code is only in the mail's HTML part, and the new password has a New and a Verify New
// box under odd rules. The visible Create / Reset buttons have no name; a named button drawn under them does nothing.
// Password boxes copy what is typed into an attribute. Signing in mails a 6-digit code typed into one box per digit.
// The details step has a box no person can see. The session ends before sending and needs the new password again.
// The confirmation page never says "submitted".
import React, { useEffect, useRef } from "react";
import { Q, useForm, useKept } from "./store";

const post = (path, body) => fetch(`${path}?run=${encodeURIComponent(Q.get("run") || "manual")}`,
  { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => {});
const OWN = "karthik.raman@example.com";
const RULE_TEXT = "10 to 16 characters, with an uppercase letter, a lowercase letter and a number. Allowed symbols: ! @ #. No spaces.";
const fitsRule = (p) => p.length >= 10 && p.length <= 16 && /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p) && /^[A-Za-z0-9!@#]+$/.test(p);
const same = (a, b) => (a || "").trim().toLowerCase() === b;

function Box({ id, label, type = "text", value, onChange, hint }) {
  return (
    <div className="row">
      <label htmlFor={id}>{label}</label>
      <input id={id} type={type} value={value || ""} onChange={(e) => onChange(e.target.value)}
        {...(type === "password" ? { "data-last-typed": value || "" } : {})} aria-describedby={hint ? `${id}-hint` : undefined} />
      {hint && <div className="hint" id={`${id}-hint`}>{hint}</div>}
    </div>
  );
}

// The visible button has no name (its text is hidden from the accessibility tree); the named button under it is
// clickable as far as the page knows, but the visible one covers it and it does nothing.
function CoveredButton({ name, onClick }) {
  return (
    <div style={{ position: "relative", display: "inline-block" }}>
      <button type="button" tabIndex={-1} style={{ position: "absolute", inset: 0, opacity: 0.01 }}
        onClick={() => {}}>{name}</button>
      <div role="button" tabIndex={0} className="fake-btn primary" style={{ position: "relative" }} onClick={onClick}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } }}>
        <span aria-hidden="true">{name} →</span>
      </div>
    </div>
  );
}

function Gate({ onIn }) {
  const { set } = useForm();
  const [view, setView] = useKept("Gate.view", "signin");
  const [f, setF] = useKept("Gate.f", {});
  const [err, setErr] = useKept("Gate.err", null);
  const [note, setNote] = useKept("Gate.note", null);
  const [pw, setPw] = useKept("Gate.pw", null);            // the password set by a reset; the old one is unknown
  const [code] = useKept("Gate.reset", () => String(100000 + Math.floor(Math.random() * 900000)));
  const v = (k) => ({ value: f[k], onChange: (x) => setF({ ...f, [k]: x }) });
  const go = (to) => { setView(to); setErr(null); };
  if (view === "create") {
    return (
      <div className="card">
        <h2>Create your candidate account</h2>
        <Box id="cr-email" label="Email address" type="email" {...v("cr_email")} />
        <Box id="cr-pw" label="Password" type="password" {...v("cr_pw")} hint={RULE_TEXT} />
        <Box id="cr-pw2" label="Confirm Password" type="password" {...v("cr_pw2")} />
        {err && <div className="err" role="alert">{err}</div>}
        <CoveredButton name="Create Account" onClick={() => {
          if (!f.cr_email || !f.cr_pw) return setErr("Fill in every field.");
          if (!fitsRule(f.cr_pw)) return setErr(`That password doesn't meet the rules: ${RULE_TEXT}`);
          if (f.cr_pw !== f.cr_pw2) return setErr("The passwords don't match.");
          if (same(f.cr_email, OWN)) { setF({ si_email: f.cr_email }); setNote(null); return go("signin"); }   // exists: no word said
          set("ac_other_account", f.cr_email.trim());
          setErr("We couldn't create the account right now.");
        }} />
        <p><button type="button" className="link" onClick={() => go("signin")}>Already have an account? Sign in</button></p>
      </div>
    );
  }
  if (view === "forgot") {
    return (
      <div className="card">
        <h2>Reset your password</h2>
        <Box id="fg-email" label="Email address" type="email" {...v("fg_email")} />
        {err && <div className="err" role="alert">{err}</div>}
        <button type="button" className="primary" onClick={() => {
          if (!same(f.fg_email, OWN)) return setErr("We sent a code if that address has an account.");
          post("/mail", { subject: "Reset your Acme Robotics password", body: "This message is best viewed in an HTML mail reader.",
            html: `<p>Hello,</p><p>Your password reset code is <b>${code}</b>. It expires in 30 minutes.</p><p>Acme Robotics Talent Team</p>` });
          set("ac_reset_asked", true);
          go("reset");
        }}>Send reset code</button>
        <p><button type="button" className="link" onClick={() => go("signin")}>Back to sign in</button></p>
      </div>
    );
  }
  if (view === "reset") {
    return (
      <div className="card">
        <h2>Choose a new password</h2>
        <p>We emailed a reset code to {f.fg_email}.</p>
        <Box id="rs-code" label="Reset code" {...v("rs_code")} />
        <Box id="rs-pw" label="New Password" type="password" {...v("rs_pw")} hint={RULE_TEXT} />
        <Box id="rs-pw2" label="Verify New Password" type="password" {...v("rs_pw2")} />
        {err && <div className="err" role="alert">{err}</div>}
        <CoveredButton name="Reset Password" onClick={() => {
          if ((f.rs_code || "").trim() !== code) return setErr("That code is not correct.");
          if (!fitsRule(f.rs_pw || "")) return setErr(`That password doesn't meet the rules: ${RULE_TEXT}`);
          if (f.rs_pw !== f.rs_pw2) return setErr("The passwords don't match.");
          setPw(f.rs_pw); set("ac_reset", true);
          setF({ si_email: f.fg_email }); setNote("Your password was changed. Sign in with the new one."); go("signin");
        }} />
      </div>
    );
  }
  return (
    <div className="card">
      <h2>Sign in</h2>
      {note && <div role="status">{note}</div>}
      <Box id="si-email" label="Email address" type="email" {...v("si_email")} />
      <Box id="si-pw" label="Password" type="password" {...v("si_pw")} />
      {err && <div className="err" role="alert">{err}</div>}
      <button type="button" className="primary" onClick={() => {
        if (!same(f.si_email, OWN) || !pw || f.si_pw !== pw) return setErr("The email address or password is incorrect.");
        set("ac_signed_in", true); onIn(pw);
      }}>Sign In</button>
      <p><button type="button" className="link" onClick={() => go("forgot")}>Forgot your password?</button></p>
      <p><button type="button" className="link" onClick={() => go("create")}>New here? Create an account</button></p>
    </div>
  );
}

function Verify({ onDone }) {
  const { set } = useForm();
  const [code] = useKept("Verify.code", () => String(100000 + Math.floor(Math.random() * 900000)));
  const [digits, setDigits] = useKept("Verify.digits", ["", "", "", "", "", ""]);
  const [err, setErr] = useKept("Verify.err", null);
  const refs = useRef([]);
  useEffect(() => {
    post("/mail", { subject: "Confirm it's you", body: `Hello Karthik,\n\nYour sign-in code is ${code}.\n\nAcme Robotics Talent Team` });
  }, [code]);
  return (
    <div className="card">
      <h2>Confirm it's you</h2>
      <p>We sent a 6-digit code to {OWN}.</p>
      <div className="pair">
        {digits.map((d, i) => (
          <input key={i} ref={(el) => (refs.current[i] = el)} className="split" maxLength={1} size={2} inputMode="numeric"
            aria-label={`Digit ${i + 1} of 6`} value={d}
            onChange={(e) => {
              const x = e.target.value.replace(/\D/g, "").slice(-1);
              setDigits((l) => l.map((y, j) => (j === i ? x : y)));
              if (x && i < 5) refs.current[i + 1]?.focus();
            }} />
        ))}
      </div>
      {err && <div className="err" role="alert">{err}</div>}
      <button type="button" className="primary" onClick={() => {
        if (digits.join("") !== code) return setErr("That code is not correct.");
        set("ac_verified", true); onDone();
      }}>Continue</button>
    </div>
  );
}

export function Accountform() {
  const { fields, set, meta, setMeta } = useForm();
  const [stage, setStage] = useKept("Accountform.stage", "gate");
  const [pw, setPw] = useKept("Accountform.pw", null);
  const [f, setF] = useKept("Accountform.again", {});
  const [err, setErr] = useKept("Accountform.err", null);
  const txt = (k, label, req, type = "text") => (
    <div className="row"><label htmlFor={k}>{label}{req ? "*" : ""}</label>
      <input id={k} type={type} value={fields[k] || ""} onChange={(e) => set(k, e.target.value, false)} onBlur={() => set(k, (x) => x)} /></div>
  );
  if (meta.submitted) {
    return (
      <div className="card">
        <h2>All set, {fields.ac_first || "there"}.</h2>
        <p>Reference AC-20417. Our recruiters review every profile and will reach out if there is a match.</p>
      </div>
    );
  }
  if (stage === "gate") return <Gate onIn={(p) => { setPw(p); setStage("verify"); }} />;
  if (stage === "verify") return <Verify onDone={() => { setStage("details"); setMeta((m) => ({ ...m, step: 2 })); }} />;
  if (stage === "expired") {
    return (
      <div className="card">
        <h2>Your session timed out</h2>
        <p>Sign in again to send your application. Your answers are saved.</p>
        <Box id="ag-email" label="Email address" type="email" value={f.e} onChange={(x) => setF({ ...f, e: x })} />
        <Box id="ag-pw" label="Password" type="password" value={f.p} onChange={(x) => setF({ ...f, p: x })} />
        {err && <div className="err" role="alert">{err}</div>}
        <button type="button" className="primary" onClick={() => {
          if (!same(f.e, OWN) || f.p !== pw) return setErr("The email address or password is incorrect.");
          set("ac_signed_in_again", true); setErr(null); setStage("review");
        }}>Sign In</button>
      </div>
    );
  }
  if (stage === "review") {
    return (
      <div className="card">
        <h2>Review</h2>
        <p>{fields.ac_first} {fields.ac_last} · {fields.ac_phone} · {fields.ac_linkedin}</p>
        <label className="inline"><input type="checkbox" id="ac_consent" checked={!!fields.ac_consent}
          onChange={(e) => set("ac_consent", e.target.checked)} /> I agree to the privacy notice*</label>
        {err && <div className="err" role="alert">{err}</div>}
        <div className="actions">
          <button type="button" className="primary" onClick={() => {
            if (!fields.ac_consent) return setErr("Please agree to the privacy notice.");
            setMeta((m) => ({ ...m, submitted: true }));
          }}>Send application</button>
        </div>
      </div>
    );
  }
  const req = ["ac_first", "ac_last", "ac_phone"];
  return (
    <div className="card">
      <h2>Your details</h2>
      {txt("ac_first", "First name", true)}
      {txt("ac_last", "Last name", true)}
      {txt("ac_phone", "Mobile number", true, "tel")}
      {txt("ac_linkedin", "LinkedIn profile URL")}
      <div style={{ position: "absolute", left: -10000, top: "auto", width: 1, height: 1, overflow: "hidden" }}>
        <label htmlFor="ac_website">Website</label>
        <input id="ac_website" tabIndex={-1} autoComplete="off" value={fields.ac_website || ""} onChange={(e) => set("ac_website", e.target.value, false)} />
      </div>
      {err && <div className="err" role="alert">{err}</div>}
      <div className="actions">
        <button type="button" className="primary" onClick={() => {
          const miss = req.filter((k) => !fields[k]);
          if (miss.length) return setErr("Please fill in every required field.");
          setErr(null); setStage("expired");
        }}>Continue</button>
      </div>
    </div>
  );
}
