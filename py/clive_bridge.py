"""A way to talk to CLIVE, Desktop Studio's assistant, over its session-bus service: the same `Call` its own window
uses, for the few operations a chat needs. Its models, keys and what it may use are still set in Desktop Studio. Nothing
here runs anything: CLIVE asks the person before it acts, and the person's answer is passed on as it was given."""
import json

from gi.repository import Gio, GLib

BUS = "org.jrf.DesktopStudio.Clive"
PATH = "/org/jrf/DesktopStudio/Clive"
IFACE = "org.jrf.DesktopStudio.Clive1"
MAX_MESSAGE = 8000


def _id(value, limit=100):
    if not isinstance(value, str) or not value or len(value) > limit:
        raise ValueError("That is not something CLIVE knows.")
    return value


def request(op, params):
    """The JSON request for CLIVE, built only from what a chat needs. Raises ValueError for anything else."""
    if op in ("state", "cancel", "history"):
        return {"op": op}
    if op == "submit":
        message = params.get("message")
        if not isinstance(message, str) or not message.strip() or len(message) > MAX_MESSAGE:
            raise ValueError("Write a message of up to 8,000 characters.")
        conversation = params.get("conversation") or ""
        return {"op": op, "message": message, "conversation": _id(conversation) if conversation else "", "attachments": []}
    if op == "approve":
        version = params.get("version")
        if isinstance(version, bool) or not isinstance(version, int):
            raise ValueError("That approval is out of date.")
        return {"op": op, "id": _id(params.get("id")), "version": version}
    if op == "confirm":
        if not isinstance(params.get("approved"), bool):
            raise ValueError("Say yes or no.")
        return {"op": op, "id": _id(params.get("id")), "approved": params["approved"]}
    if op == "view":  # "" is a new, empty chat
        conversation = params.get("conversation")
        return {"op": op, "conversation": "" if conversation == "" else _id(conversation)}
    if op == "delete":
        return {"op": op, "conversation": _id(params.get("conversation"))}
    raise ValueError("Simple Manager only chats with CLIVE. Set it up in Desktop Studio.")


def call(op, params, done, error):
    """Asks CLIVE and gives `done` its answer. CLIVE not running is an error in words, never a start: it is started
    from the services card."""
    try:
        body = json.dumps(request(op, params))
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    except (ValueError, GLib.Error) as exc:
        return error(str(exc) or "CLIVE could not be reached.")

    def got(conn, res):
        try:
            reply = json.loads(conn.call_finish(res).unpack()[0])
        except GLib.Error as exc:
            gone = "NameHasNoOwner" in exc.message or "ServiceUnknown" in exc.message
            return error("CLIVE isn’t running. Start it from Background services." if gone else "CLIVE didn’t answer.")
        except (ValueError, IndexError):
            return error("CLIVE sent something Simple Manager can’t read.")
        if reply.get("ok") is True:
            return done(reply.get("result"))
        error(str(reply.get("error") or "CLIVE could not do that.")[:300])

    bus.call(BUS, PATH, IFACE, "Call", GLib.Variant("(s)", (body,)), GLib.VariantType("(s)"), Gio.DBusCallFlags.NO_AUTO_START, 15000, None, got)
