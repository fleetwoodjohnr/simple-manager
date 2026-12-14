"""For the container tests (never on the host): the real sidecar, run as the current user, with a text polkit agent
(pkttyagent) registered for its process standing in for the desktop's password prompt. The agent answers every
prompt with answer["password"] and counts them in answer["prompts"]; answer["before"], when set, runs first (to act while a
transaction waits for its password)."""
import json
import os
import pty
import signal
import subprocess
import sys
import termios
import threading
import time

sys.stdout.reconfigure(line_buffering=True)
sidecar = subprocess.Popen([sys.executable, "-I", "/src/py/sm_py.py"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
answer = {"password": "", "prompts": 0, "before": None}

agent, fd = pty.fork()
if agent == 0:
    os.execv("/usr/bin/pkttyagent", ["pkttyagent", "--process", str(sidecar.pid)])


def answer_prompts():
    buf = b""
    while True:
        try:
            chunk = os.read(fd, 1024)
        except OSError:
            return
        if not chunk:
            return
        buf += chunk
        sys.stderr.write("agent: " + chunk.decode(errors="replace").replace("\r", "").replace("\n", "\n       ") + "\n")
        if b"assword" in buf:
            answer["prompts"] += 1
            if answer["before"]:
                answer["before"]()
            # The agent may print the prompt before turning echo off, which flushes anything typed sooner:
            # wait until echo is off (the master reports the terminal's settings).
            deadline = time.time() + 30
            while termios.tcgetattr(fd)[3] & termios.ECHO and time.time() < deadline:
                time.sleep(0.02)
            os.write(fd, answer["password"].encode() + b"\n")
            buf = b""


threading.Thread(target=answer_prompts, daemon=True).start()
time.sleep(1.5)  # let the agent register
next_id = [0]


def too_slow(_sig, _frame):
    print(f"FAIL request {next_id[0]} had no answer within 10 minutes")
    os._exit(1)


signal.signal(signal.SIGALRM, too_slow)


def ask(method, **params):
    next_id[0] += 1
    sidecar.stdin.write(json.dumps({"id": next_id[0], "method": method, "params": params}) + "\n")
    sidecar.stdin.flush()
    signal.alarm(600)
    reply = json.loads(sidecar.stdout.readline())
    signal.alarm(0)
    assert reply["id"] == next_id[0], reply
    return reply


def check(label, ok, detail):
    print(("ok   " if ok else "FAIL ") + label + ("" if ok else f": {json.dumps(detail)[:1500]}"))
    if not ok:
        sys.exit(1)


def finish(what):
    sidecar.stdin.close()
    sidecar.wait(timeout=30)
    print(f"{what} passed")
