import React from "react";
import { createRoot } from "react-dom/client";
import { Q, REDRAW, SLOW, Store } from "./store";
import { Address, Basics, Experience, EXPERIENCE_INITIAL, Languages, LANGUAGES_INITIAL, Widgets, Wizard } from "./scenarios";
import { Applied, Asks, Groups, Html, IcimsInner, IcimsOuter, Oracle, Refuse, Sap, Sections, Widgets2, WIDGETS2_INITIAL, Workday } from "./scenarios2";
import { Dropzone, Hidden } from "./scenarios4";
import { Longform } from "./scenarios5";
import { Modal } from "./scenarios6";
import { Traps, TRAPS_INITIAL } from "./scenarios7";
import { Trapform, TRAPFORM_INITIAL } from "./scenarios8";
import { Bigform } from "./scenarios9";
import { Pickform } from "./scenarios10";
import { Entryform, ENTRYFORM_INITIAL } from "./scenarios11";
import { Accountform } from "./scenarios12";
import { Flowform, FLOWFORM_INITIAL } from "./scenarios13";
import { Hardform } from "./scenarios14";
import "./style.css";

const SCENARIOS = { basics: Basics, widgets: Widgets, address: Address, experience: Experience, languages: Languages, wizard: Wizard,
  oracle: Oracle, workday: Workday, sap: Sap, icims: IcimsInner, sections: Sections, html: Html, widgets2: Widgets2,
  groups: Groups, asks: Asks, refuse: Refuse, applied: Applied,
  hidden: Hidden, dropzone: Dropzone, longform: Longform, modal: Modal, traps: Traps, trapform: Trapform, bigform: Bigform, pickform: Pickform,
  entryform: Entryform, accountform: Accountform, flowform: Flowform, hardform: Hardform };
const INITIAL = { experience: EXPERIENCE_INITIAL, languages: LANGUAGES_INITIAL, widgets2: WIDGETS2_INITIAL, traps: TRAPS_INITIAL, trapform: TRAPFORM_INITIAL, entryform: ENTRYFORM_INITIAL, flowform: FLOWFORM_INITIAL };

// A form whose questions depend on the job's own title or city says so here; the rest share one listing.
const LISTING = { entryform: ["Associate Software Engineer", "Pune, Maharashtra, India"], hardform: ["Platform Engineer", "Hyderabad, Telangana, India"] };

// Forms a company page holds in a cross-origin iframe (localhost vs 127.0.0.1), as embedded hiring platforms do.
const EMBEDDED = new Set(["flowform"]);

function Embedded({ s }) {
  const q = new URLSearchParams(location.search);
  q.set("inner", "1");
  const host = location.hostname === "127.0.0.1" ? "localhost" : "127.0.0.1";
  const [title] = LISTING[s] || ["Software Engineer I"];
  document.title = `${title} - Acme Robotics Careers`;
  return (
    <div className="page">
      <header><div className="brand">Acme Robotics Careers</div><h1>{title}</h1>
        <p>Build and maintain robot fleet software in Python and C++. Freshers welcome.</p></header>
      <iframe title="Job application" src={`${location.protocol}//${host}:${location.port}/?${q}`}
        style={{ width: "100%", height: "80vh", border: "1px solid #ccc", background: "#fff" }} />
    </div>
  );
}

function App() {
  const s = Q.get("s");
  if (s === "icims") return <IcimsOuter />;       // the company page; the form is in a cross-origin iframe
  if (EMBEDDED.has(s) && Q.get("inner") !== "1") return <Embedded s={s} />;
  const inner = s === "icims-inner";
  const C = SCENARIOS[inner ? "icims" : s];
  if (!C) {
    return (
      <div className="page"><h1>formwright test bench</h1><ul>
        {Object.keys(SCENARIOS).map((k) => (
          <li key={k}><a href={`?s=${k}`}>{k}</a> · <a href={`?s=${k}&redraw=1`}>redraw</a> · <a href={`?s=${k}&redraw=1&slow=1`}>redraw+slow</a></li>
        ))}
      </ul></div>
    );
  }
  const [title, place] = LISTING[s] || ["Software Engineer I", "Chennai, Tamil Nadu, India"];
  document.title = `${title} - Acme Robotics Careers`;
  if (inner) return <div className="page"><Store scenario="icims"><C /></Store></div>;
  if (EMBEDDED.has(s)) return <div className="page"><Store scenario={s} initial={INITIAL[s]}><C /></Store></div>;
  return (
    <div className="page">
      <header>
        <div className="brand">Acme Robotics Careers</div>
        <h1>{title}</h1>
        <div className="hint">{place} · Full-time · Req ID BENCH-{s}{REDRAW ? " · redraw" : ""}{SLOW ? " · slow" : ""}</div>
        <p>Build and maintain robot fleet software in Python and C++. 0–2 years of experience. Freshers welcome.</p>
      </header>
      <Store scenario={s} initial={INITIAL[s]}><C /></Store>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
