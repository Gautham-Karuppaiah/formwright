"""Evidence of repeated unsuccessful input, retained across model context splits."""
import json
from pathlib import Path

from .control import change

WARNING = ("Controller progress warning: repeated input has not produced a verified change. "
           "Opening a menu or typing a search is not a confirmed selection. Reconsider the current assumption, "
           "inspect the available choices or parent category, and try another approach. "
           "Preserve completed work. If this still fails, request help. "
           "The controller may hand over continued unsuccessful work.")


def _episode():
    return {"attempts": 0, "warned": False, "after_warning": 0, "tools": [], "views": [], "repeats": 0}


def _tick(episode, event, explicit=False):
    episode["attempts"] += 1
    tool = event["tool"]
    if tool not in episode["tools"]:
        episode["tools"].append(tool)
    view = event["after"]["view"]
    repeated = view in episode["views"]
    if repeated:
        episode["repeats"] += 1
    else:
        episode["views"] = (episode["views"] + [view])[-24:]
    if episode["warned"]:
        if episode.get("warning_opportunity") == event.get("opportunity", event["id"]):
            return None
        episode["post_total"] = episode.get("post_total", 0) + 1
        if explicit or repeated:
            episode["after_warning"] += 1
        if not episode.get("handover_reported") and (episode["after_warning"] >= 4 or episode["post_total"] >= 12):
            episode["handover_reported"] = True
            return "handover"
    elif (explicit and episode["attempts"] >= 6) or (episode["attempts"] >= 12 and episode["repeats"] >= 6):
        episode["warned"] = True
        episode["warning_opportunity"] = event.get("opportunity", event["id"])
        return "warning"


def advance(state, event):
    """Consume one trusted observer event. No page strings participate in routing."""
    monitor = state.setdefault("stall", {})
    if state.get("route") or any(state.get(k) for k in
            ("send_pending", "approval_pending", "uncertain_delivery", "delivery_uncertain", "delivery_confirmed", "applicant_pending")):
        return None
    before, after = event.get("before"), event.get("after")
    if not before or not after:
        monitor["uncertain_observations"] = monitor.get("uncertain_observations", 0) + 1
        return None
    model = state.get("model", "default")
    if monitor.get("scope") != after["scope"]:
        monitor.update(scope=after["scope"], goals={}, general=_episode(), values={}, successful=[], record_states=[])
    if monitor.get("model") != model:
        prior_model = monitor.get("model")
        goals = {key: {**_episode(), "prior_attempts": episode["attempts"], "prior_model": prior_model}
                 for key, episode in monitor.get("goals", {}).items()}
        monitor.update(model=model, goals=goals, general=_episode())
    goals = monitor.setdefault("goals", {})
    values = monitor.setdefault("values", {})
    outcomes = event.get("outcomes", [])
    # UNSURE asks for a check, not a redo: only NOT DONE is failure evidence
    failed_values = {o.get("key") for o in outcomes if o["status"] == "no"}
    progress = before["scope"] != after["scope"]
    records = monitor.setdefault("record_states", [])
    if before.get("records") and before["records"] not in records:
        records.append(before["records"])
    if after.get("records") and after["records"] not in records:
        records.append(after["records"])
        progress = True
    monitor["record_states"] = records[-32:]
    for field in before["fields"]:
        if field["value"] is not None:
            values.setdefault(field["key"], [field["value"]])
    prior_fields = {f["key"]: f for f in before["fields"]}
    for field in after["fields"]:
        previous = values.get(field["key"])
        if field["value"] is None:
            continue
        old_display = prior_fields.get(field["key"], {}).get("display")
        changed_display = old_display is not None and old_display != field["value"]
        if field["nonempty"] and not field.get("invalid") and field["key"] not in failed_values and (
                (previous is not None and field["value"] not in previous) or changed_display):
            progress = True
            goals.pop(field["key"], None)
        values[field["key"]] = previous if previous and field["value"] in previous else ((previous or []) + [field["value"]])[-16:]
    for outcome in outcomes:
        key = outcome.get("key")
        if key and outcome["status"] == "yes":
            goals.pop(key, None)
            # Repeating an already successful fill is not new progress.
            successful = monitor.setdefault("successful", [])
            if key not in successful:
                successful.append(key)
                progress = True
    if progress:
        monitor["general"] = _episode()
    if not event.get("mutation"):
        return None
    failures = {o["key"] for o in outcomes if o.get("key") and o["status"] == "no"}
    unattempted = {o.get("key") for o in outcomes if o["status"] == "not_attempted"}
    targets = set(before.get("targets") or []) - {None} - unattempted
    if event.get("error"):
        failures.update(targets)
    for key in failures:
        goals.setdefault(key, _episode())
    candidates = []
    for key in targets | failures:
        if key in goals:
            candidates.append((key, goals[key], True))
    if not progress and before.get("complete", True) and after.get("complete", True):
        candidates.append(("page", monitor.setdefault("general", _episode()), False))
    signals = []
    for key, episode, explicit in candidates:
        signal = _tick(episode, event, explicit)
        if signal:
            signals.append((signal, key, episode))
    if not signals:
        return None
    signal, key, episode = max(signals, key=lambda s: s[0] == "handover")
    entry = {"signal": signal, "goal": key, "model": model, "event": event["id"],
             "attempts": episode["attempts"], "tools": episode["tools"][:]}
    monitor["history"] = (monitor.get("history", []) + [entry])[-32:]
    if signal == "handover" and state.get("stall_mode", "recover") == "recover":
        state.update(route="stall", reason="Repeated unsuccessful input continued after a controller warning",
                     stall_evidence=entry)
    if signal == "warning":
        goal = "the same control" if key != "page" else "the current page task"
        return WARNING + f" Evidence for {goal}: {episode['attempts']} unsuccessful inputs using " + ", ".join(episode["tools"]) + "."
    return None


def poll(control, journal):
    """Consume each complete journal entry once while holding the controller's update lock."""
    def apply(state):
        if state.get("stall_mode") == "off":
            return None
        monitor = state.setdefault("stall", {})
        opportunity = monitor.get("opportunity", 0) + 1
        monitor["opportunity"] = opportunity
        offset = monitor.get("offset", 0)
        warnings = []
        with Path(journal).open("rb") as source:
            source.seek(offset)
            for line in source:
                if not line.endswith(b"\n"):
                    break
                event = json.loads(line)
                seen = monitor.setdefault("seen", [])
                warning = None
                if event["id"] not in seen and event.get("generation") == state.get("generation"):
                    event["opportunity"] = opportunity
                    warning = advance(state, event)
                    monitor["seen"] = (seen + [event["id"]])[-256:]
                if warning:
                    warnings.append(warning)
                offset += len(line)
        state["stall"]["offset"] = offset
        return "\n".join(warnings) or None
    return change(control, apply)
