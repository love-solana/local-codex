"""Python worker: runs code for the agent's `run_python` tool and for python cron jobs.

Bound to 127.0.0.1 only and every request must carry the internal bearer token.
"""

import os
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


@app.get("/health")
def health() -> dict:
    return {"ok": True, "service": "ebb-worker", "python": sys.version.split()[0]}


@app.post("/exec", dependencies=[Depends(require_token)])
def execute(req: ExecRequest) -> dict:
    cwd = req.cwd if req.cwd and Path(req.cwd).is_dir() else None
    with tempfile.TemporaryDirectory(prefix="ebb-py-") as tmp:
        script = Path(tmp) / "snippet.py"
        script.write_text(req.code, encoding="utf-8")
        started = time.perf_counter()
        try:
            proc = subprocess.run(
                [sys.executable, "-X", "utf8", str(script)],
                cwd=cwd or tmp,
                input=req.stdin,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=req.timeout,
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


if __name__ == "__main__":
    config = uvicorn.Config(app, host="127.0.0.1", port=PORT, log_level="warning")
    server = uvicorn.Server(config)

    original_startup = server.startup

    async def startup(sockets=None):
        await original_startup(sockets)
        port = server.servers[0].sockets[0].getsockname()[1]
        print(f"EBB_WORKER_LISTENING {port}", flush=True)

    server.startup = startup
    server.run()
