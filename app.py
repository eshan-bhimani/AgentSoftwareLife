"""Dependency-free web server for the Atlas Lifecycle dashboard.

Run with: python app.py
"""

import json
import os
import re
import subprocess
import sys
import threading
from datetime import UTC, datetime
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()
ROOT = Path(__file__).parent
MAX_INPUT = 500
INJECTION_PATTERNS = re.compile(
    r"(ignore (previous|all|prior)|forget (everything|instructions)|you are now|"
    r"act as|disregard|system prompt|jailbreak|override|bypass|<\|.*?\|>)", re.I
)
_graph = None
_operation_lock = threading.Lock()
OPERATIONS = {
    "cache_status": {"label": "Check local cache", "command": ["00_download_data.py", "--check"], "mutates": False},
    "download_data": {"label": "Download lifecycle data", "command": ["00_download_data.py"], "mutates": True},
    "live_ingest": {"label": "Live ingest to Atlas", "command": ["01_ingest.py"], "mutates": True},
    "cached_ingest": {"label": "Ingest cached data", "command": ["01b_ingest_local.py"], "mutates": True},
    "setup_index": {"label": "Build Vector Search index", "command": ["02_setup_index.py"], "mutates": True},
    "quick_evaluate": {"label": "Run quick retrieval evaluation", "command": ["03_evaluate.py", "--quick"], "mutates": False},
    "full_evaluate": {"label": "Run full retrieval evaluation", "command": ["03_evaluate.py"], "mutates": False},
    "verify_setup": {"label": "Verify provider setup", "command": ["verify_setup.py"], "mutates": False},
}


def strip_ansi(text: str) -> str:
    return re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", text)


def run_operation(payload: dict) -> dict:
    action = str(payload.get("action", ""))
    operation = OPERATIONS.get(action)
    if operation is None:
        return {"error": "Unknown operation."}
    if operation["mutates"] and payload.get("confirm") is not True:
        return {"error": "This operation changes external data. Confirmation is required."}
    if not _operation_lock.acquire(blocking=False):
        return {"error": "Another lifecycle operation is already running."}
    try:
        try:
            process = subprocess.run(
                [sys.executable, *operation["command"]], cwd=ROOT, text=True,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=480,
            )
            output = process.stdout or "No output returned."
            return {"action": action, "label": operation["label"], "ok": process.returncode == 0,
                    "output": strip_ansi(output)[-24000:], "exit_code": process.returncode}
        except subprocess.TimeoutExpired as exc:
            output = (exc.stdout or "") if isinstance(exc.stdout, str) else ""
            return {"action": action, "label": operation["label"], "ok": False,
                    "output": strip_ansi(output) + "\nOperation timed out after 8 minutes.", "exit_code": None}
    finally:
        _operation_lock.release()


def scan_machine() -> dict:
    """Return actual scanner.py findings, enriched from Atlas when configured."""
    from agent.scanner import scan_all

    items = scan_all()
    today = datetime.now(UTC).date()
    records = []
    lookup_error = None
    collection = None
    try:
        from pymongo import MongoClient
        uri = os.getenv("MONGO_URI")
        if not uri:
            raise RuntimeError("MongoDB is not configured")
        client = MongoClient(uri, serverSelectionTimeoutMS=5000)
        collection = client[os.getenv("MONGO_DB", "techdebt_copilot")][os.getenv("MONGO_COLLECTION", "eol_lifecycle")]
    except Exception as exc:
        lookup_error = str(exc)

    for item in items:
        doc = collection.find_one(
            {"product_name": item["eol_product"], "cycle": item["cycle"]},
            {"_id": 0, "product_label": 1, "eol": 1, "eol_display": 1, "extended_support": 1, "extended_support_display": 1, "support": 1, "support_display": 1, "category": 1},
        ) if collection is not None else None
        # Extended support is the final security coverage milestone. When it is
        # present, its end—not the standard EOL date—is this product's final EOL.
        final_eol = (doc or {}).get("extended_support") or (doc or {}).get("eol")
        days = None
        if final_eol:
            try:
                days = (datetime.strptime(final_eol, "%Y-%m-%d").date() - today).days
            except ValueError:
                pass
        if days is None:
            urgency = "UNKNOWN"
        elif days < 0:
            urgency = "EXPIRED"
        elif days <= 30:
            urgency = "CRITICAL"
        elif days <= 90:
            urgency = "HIGH"
        elif days <= 365:
            urgency = "MEDIUM"
        else:
            urgency = "OK"
        records.append({
            "name": (doc or {}).get("product_label") or item["eol_product"].replace("-", " ").title(),
            "version": item["version"], "cycle": item["cycle"], "source": item["source"],
            "status": urgency, "final_eol": final_eol or "Not found in Atlas",
            "support_end": (doc or {}).get("support_display") or (doc or {}).get("support") or "Not recorded",
            "standard_eol": (doc or {}).get("eol_display") or (doc or {}).get("eol") or "Not recorded",
            "days": days, "extended_support": (doc or {}).get("extended_support_display") or (doc or {}).get("extended_support"),
            "provider": (doc or {}).get("category") or "Local scan",
        })
    rank = {"EXPIRED": 0, "CRITICAL": 1, "HIGH": 2, "MEDIUM": 3, "OK": 4, "UNKNOWN": 5}
    records.sort(key=lambda row: (rank[row["status"]], row["days"] if row["days"] is not None else 999999))
    return {"records": records, "atlas_connected": collection is not None, "lookup_error": lookup_error}


def get_graph():
    global _graph
    if _graph is None:
        from agent.graph import build_graph, get_checkpointer
        _graph = build_graph(checkpointer=get_checkpointer())
    return _graph


def answer_question(payload: dict) -> dict:
    from langchain_core.messages import AIMessage, HumanMessage

    question = str(payload.get("message", "")).strip()
    thread_id = str(payload.get("thread_id", "")).strip()
    if not question or not thread_id:
        return {"error": "A message and thread ID are required."}
    if len(question) > MAX_INPUT:
        return {"error": f"Please keep questions under {MAX_INPUT} characters."}
    if INJECTION_PATTERNS.search(question):
        return {"error": "Ask me about software versions, EOL dates, or CVE risks."}

    reply = ""
    tool_calls = []
    config = {"configurable": {"thread_id": thread_id}}
    for chunk in get_graph().stream(
        {"messages": [HumanMessage(content=question)]}, config=config, stream_mode="values"
    ):
        messages = chunk.get("messages", [])
        if not messages:
            continue
        last = messages[-1]
        for tool_call in getattr(last, "tool_calls", []) or []:
            name = tool_call.get("name", "tool")
            if name not in tool_calls:
                tool_calls.append(name)
        if isinstance(last, AIMessage) and isinstance(last.content, str) and last.content:
            reply = last.content
    return {"reply": reply or "I couldn't produce a lifecycle assessment.", "tools": tool_calls}


class DashboardHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / "web"), **kwargs)

    def do_POST(self):
        if self.path not in {"/api/chat", "/api/scan", "/api/operations"}:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        try:
            if self.path == "/api/scan":
                result, code = scan_machine(), HTTPStatus.OK
            else:
                length = int(self.headers.get("Content-Length", "0"))
                payload = json.loads(self.rfile.read(length))
                result = run_operation(payload) if self.path == "/api/operations" else answer_question(payload)
                code = HTTPStatus.BAD_REQUEST if "error" in result else HTTPStatus.OK
        except Exception as exc:
            result, code = {"error": f"Lifecycle service unavailable: {exc}"}, HTTPStatus.INTERNAL_SERVER_ERROR
        body = json.dumps(result).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", 8000), DashboardHandler)
    print("Atlas Lifecycle available at http://localhost:8000")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()
