"""Read progress evidence and optionally request one fresh session with the recovery model."""
import json
from pathlib import Path

from .control import change


def _changed_values(before, after):
    """Compare values in journals written before the observer recorded the changes directly."""
    prior = {f["key"]: f["value"] if f["value"] is not None else f.get("display") for f in before["fields"]}
    return [f["key"] for f in after["fields"] if f["key"] in prior and f["value"] is not None
            and prior[f["key"]] is not None and prior[f["key"]] != f["value"]]


def advance(state, event):
    """Consume an observer event and return the evidence of a newly detected model loop, if any."""
    if state.get("route") or any(state.get(k) for k in (
            "send_pending", "approval_pending", "uncertain_delivery", "delivery_uncertain",
            "delivery_confirmed", "applicant_pending")):
        return None
    monitor = state.setdefault("stall", {})
    before, after = event.get("before"), event.get("after")
    if not before or not after:
        monitor.pop("cycle", None)
        monitor["uncertain_observations"] = monitor.get("uncertain_observations", 0) + 1
        return None
    if not event.get("mutation"):
        return None
    changed = event["changed"] if "changed" in event else _changed_values(before, after)
    if changed:
        counts = monitor.setdefault("value_changes", {})
        counts[event["tool"]] = counts.get(event["tool"], 0) + 1

    incomplete = not (before.get("complete", True) and after.get("complete", True))
    moved = before["scope"] != after["scope"] or before.get("records") != after.get("records")
    if incomplete or changed or moved or event.get("error") or event.get("outcomes") or not event.get("action"):
        monitor.pop("cycle", None)
        return None
    if state.get("stall_mode") != "recover" or state.get("model_loop") or state.get("recovery_used"):
        return None
    recovery = state.get("recovery_model")
    if not recovery or recovery == state.get("model"):
        return None

    # A tool error or an unchanged page can mean the tool is broken. Count a model loop only when
    # the same two working actions reproduce a whole A→B→A view cycle with no change to field values.
    if before["view"] == after["view"]:
        monitor.pop("cycle", None)
        return None
    cycle = monitor.get("cycle", [])
    if cycle and (cycle[-1]["generation"] != event["generation"] or
                  cycle[-1]["scope"] != before["scope"] or cycle[-1]["after"] != before["view"]):
        cycle = []
    transition = {"generation": event["generation"], "scope": before["scope"], "action": event["action"],
                  "before": before["view"], "after": after["view"]}
    # Two complete passes prove the two-action cycle recurred.
    cycle = (cycle + [transition])[-4:]
    monitor["cycle"] = cycle
    if len(cycle) == 4 and cycle[:2] == cycle[2:]:
        evidence = {"model": state["model"], "event": event["id"],
                    "reason": "The same two successful inputs returned to the same page view twice without a field value change."}
        state["model_loop"] = evidence
        return evidence
    return None


def poll(control, journal):
    """Consume complete journal entries once under the controller's update lock."""
    def apply(state):
        if state.get("stall_mode") == "off":
            return None
        monitor = state.setdefault("stall", {})
        offset = monitor.get("offset", 0)
        with Path(journal).open("rb") as source:
            source.seek(offset)
            for line in source:
                if not line.endswith(b"\n"):
                    break
                event = json.loads(line)
                seen = monitor.setdefault("seen", [])
                if event["id"] not in seen and event.get("generation") == state.get("generation"):
                    advance(state, event)
                    # Bound the cache for overlapping writes and replay. The byte offset handles ordinary reads.
                    monitor["seen"] = (seen + [event["id"]])[-256:]
                offset += len(line)
        monitor["offset"] = offset
        return state.get("model_loop")
    return change(control, apply)


def claim_recovery(control, current_model):
    """Return the next model once for a watcher-requested session change."""
    def claim(state):
        recovery = state.get("recovery_model")
        if state.get("model_loop") and recovery and recovery != current_model and not state.get("recovery_used"):
            state["recovery_used"] = True
            return recovery
        return None
    return change(control, claim)
