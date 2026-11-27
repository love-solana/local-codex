"""Python worker: runs code for the agent's `run_python` tool and for python cron jobs.

Bound to 127.0.0.1 only and every request must carry the internal bearer token.
"""

import os
import importlib.metadata
import runpy
import uuid
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import uvicorn
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

TOKEN = os.environ.get("EBB_INTERNAL_TOKEN", "")
PORT = int(os.environ.get("EBB_WORKER_PORT", "0") or 0)
MAX_OUTPUT = 100_000
FILES_ROOT = Path(os.environ.get("EBB_FILES_DIR") or os.environ.get("EBB_DATA_DIR") or ".").resolve()

app = FastAPI(title="ebb-worker")


def require_token(authorization: str = Header(default="")) -> None:
    if not TOKEN or authorization != f"Bearer {TOKEN}":
        raise HTTPException(status_code=401, detail="Missing or invalid token")


class ExecRequest(BaseModel):
    code: str
    cwd: str | None = None
    timeout: int = Field(default=120, ge=1, le=3600)
    stdin: str | None = None


def clip(text: str) -> str:
    return text if len(text) <= MAX_OUTPUT else text[:MAX_OUTPUT] + "\n…(truncated)"


def script_command(script: Path) -> list[str]:
    if getattr(sys, "frozen", False):
        return [sys.executable, "--execute-script", str(script)]
    return [sys.executable, "-X", "utf8", str(script)]


@app.get("/health")
def health() -> dict:
    packages = {}
    for name in ("pandas", "openpyxl", "numpy"):
        try:
            packages[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            packages[name] = None
    return {"ok": True, "service": "ebb-worker", "python": sys.version.split()[0], "packages": packages}


@app.post("/exec", dependencies=[Depends(require_token)])
def execute(req: ExecRequest) -> dict:
    cwd = req.cwd if req.cwd and Path(req.cwd).is_dir() else None
    with tempfile.TemporaryDirectory(prefix="ebb-py-") as tmp:
        script = Path(tmp) / "snippet.py"
        script.write_text(req.code, encoding="utf-8")
        started = time.perf_counter()
        try:
            proc = subprocess.run(
                script_command(script),
                cwd=cwd or tmp,
                input=req.stdin,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=req.timeout,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            return {
                "exit_code": proc.returncode,
                "stdout": clip(proc.stdout),
                "stderr": clip(proc.stderr),
                "timed_out": False,
                "duration_ms": round((time.perf_counter() - started) * 1000),
            }
        except subprocess.TimeoutExpired as err:
            return {
                "exit_code": -1,
                "stdout": clip(err.stdout or "") if isinstance(err.stdout, str) else "",
                "stderr": clip(err.stderr or "") if isinstance(err.stderr, str) else "",
                "timed_out": True,
                "duration_ms": round((time.perf_counter() - started) * 1000),
            }


class AnalyzeRequest(BaseModel):
    chat_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,128}$")
    code: str = Field(min_length=1, max_length=1_000_000)
    timeout: int = Field(default=180, ge=1, le=1800)


def chat_directory(kind: str, chat_id: str) -> Path:
    target = FILES_ROOT / kind / chat_id
    target.mkdir(parents=True, exist_ok=True)
    resolved = target.resolve()
    if not resolved.is_relative_to(FILES_ROOT):
        raise HTTPException(status_code=400, detail="Invalid chat folder")
    return resolved


def output_snapshot(folder: Path) -> dict[str, tuple[int, int]]:
    return {
        file.relative_to(folder).as_posix(): (file.stat().st_size, file.stat().st_mtime_ns)
        for file in folder.rglob("*")
        if file.is_file() and not file.is_symlink() and file.resolve().is_relative_to(folder)
    }


@app.post("/analyze", dependencies=[Depends(require_token)])
def analyze(req: AnalyzeRequest) -> dict:
    inputs = chat_directory("inputs", req.chat_id)
    run_id = uuid.uuid4().hex
    outputs = chat_directory("outputs", req.chat_id) / run_id
    outputs.mkdir()
    prelude = "\n".join([
        "from pathlib import Path",
        "import pandas as pd",
        "import numpy as np",
        "import openpyxl",
        f"INPUT_DIR = Path({str(inputs)!r})",
        f"OUTPUT_DIR = Path({str(outputs)!r})",
        "INPUT_FILES = sorted(p for p in INPUT_DIR.iterdir() if p.is_file() and not p.is_symlink())",
        # Bounded default reprs; code can still explicitly print a summary/table.
        "pd.set_option('display.max_rows', 20)",
        "pd.set_option('display.max_columns', 20)",
        "np.set_printoptions(threshold=100)",
    ])
    started = time.perf_counter()
    timed_out = False
    with tempfile.TemporaryDirectory(prefix="ebb-analysis-") as tmp:
        script = Path(tmp) / "analysis.py"
        script.write_text(prelude + "\n" + req.code, encoding="utf-8")
        stdout_path, stderr_path = Path(tmp) / "stdout", Path(tmp) / "stderr"
        with stdout_path.open("wb") as stdout, stderr_path.open("wb") as stderr:
            try:
                proc = subprocess.run(script_command(script), cwd=outputs, stdin=subprocess.DEVNULL,
                                      stdout=stdout, stderr=stderr, timeout=req.timeout,
                                      env={**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"},
                                      creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
                exit_code = proc.returncode
            except subprocess.TimeoutExpired:
                exit_code, timed_out = -1, True
        def bounded_text(file: Path) -> str:
            with file.open("rb") as stream:
                data = stream.read(MAX_OUTPUT + 1)
            return clip(data.decode("utf-8", errors="replace"))
        stdout_text, stderr_text = bounded_text(stdout_path), bounded_text(stderr_path)
    after = output_snapshot(outputs)
    files = [{"chatId": req.chat_id, "name": f"{run_id}/{name}", "size": size}
             for name, (size, _modified) in after.items()]
    return {"kind": "data-analysis", "chatId": req.chat_id, "exit_code": exit_code,
            "stdout": stdout_text, "stderr": stderr_text, "timed_out": timed_out,
            "duration_ms": round((time.perf_counter() - started) * 1000), "files": files}


if __name__ == "__main__":
    if getattr(sys, "frozen", False) and len(sys.argv) == 3 and sys.argv[1] == "--execute-script":
        script_path = sys.argv[2]
        sys.argv = [script_path]
        runpy.run_path(script_path, run_name="__main__")
        sys.exit(0)
    config = uvicorn.Config(app, host="127.0.0.1", port=PORT, log_level="warning")
    server = uvicorn.Server(config)

    original_startup = server.startup

    async def startup(sockets=None):
        await original_startup(sockets)
        port = server.servers[0].sockets[0].getsockname()[1]
        print(f"EBB_WORKER_LISTENING {port}", flush=True)

    server.startup = startup
    server.run()
