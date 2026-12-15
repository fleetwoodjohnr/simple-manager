"""Manager's local CLIVE integration. No access to the legacy agent, model or its write tools."""
import os
import platform

from desktop_studio import config
from desktop_studio.clive.integrations.base import Capability, Integration, Tool


def desktop(_context, _arguments):
    import widgets
    # Use the existing session-bus adapter. Never return connector names, filenames, widget text or options.
    attached = widgets.monitors()
    if os.path.lexists(config.CONFIG_PATH):
        raw = config.read_json(config.CONFIG_PATH)
        if not isinstance(raw, dict) or not isinstance(raw.get("widgets"), list):
            raise ValueError()
        if raw.get("version", 1) not in range(1, config.SCHEMA_VERSION + 1):
            raise ValueError()
    cfg = config.load()
    active = [w for w in cfg.widgets if w.enabled]
    absent = sum(isinstance(w.monitor, str) and w.monitor not in attached for w in active) if attached else None
    return {"kind": "desktop", "displays": len(attached) or None, "widgets": len(active),
            "missing": absent, "saved": os.path.exists(config.CONFIG_PATH)}


def system(_context, _arguments):
    return {"kind": "system", "platform": platform.system(), "architecture": platform.machine(),
            "processors": os.cpu_count()}


def counts(context, keys):
    if not isinstance(context, dict) or set(context) != set(keys):
        raise ValueError()
    if any(type(n) is not int or not 0 <= n <= 2**53 - 1 for n in context.values()):
        raise ValueError()
    return context


def health(context, _arguments):
    data = counts(context, ("at", "findings", "security", "critical", "limitations", "fixable"))
    if not data["critical"] <= data["security"] <= data["findings"] or data["fixable"] > data["security"]:
        raise ValueError()
    return {"kind": "health", **data}


def cleanup(context, _arguments):
    data = counts(context, ("at", "safe", "regenerable", "review", "blocked"))
    return {"kind": "cleanup", **data}


MANAGER = Integration("manager", "Simple Manager", "system", "computer", "Local reports",
                      (Capability("summary", "Read a requested summary", "read"),))
TOOLS = {
    name: Tool(name, description, {}, "summary", handler, MANAGER.id)
    for name, description, handler in (
        ("desktop", "Count enabled widgets and check their display assignments", desktop),
        ("system", "Read the operating system, architecture and logical processor count", system),
        ("health", "Review counts from the latest checkup in this session", health),
        ("cleanup", "Review cleanup categories without file names", cleanup),
    )
}


def inspect(request):
    if not isinstance(request, dict) or set(request) != {"tool", "context"}:
        raise ValueError()
    tool = TOOLS.get(request["tool"])
    if not tool or tool.integration_for({}) != MANAGER.id or tool.parameters:
        raise ValueError()
    capability = MANAGER.capability(tool.capability_for({}))
    if not capability or capability.kind != "read" or capability.risk != "low" or MANAGER.writes:
        raise ValueError()
    if tool.name in ("desktop", "system") and request["context"] != {}:
        raise ValueError()
    return tool.handler(request["context"], {})
