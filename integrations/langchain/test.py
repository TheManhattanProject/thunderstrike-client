"""Run both native binding suites against the SDK's disposable protocol server."""

import os
from pathlib import Path
import subprocess
import sys
from uuid import uuid4

from langchain_core.documents import Document
from thunderstrike import Thunderstrike
from langchain_thunderstrike import (
    ThunderstrikeByteStore,
    ThunderstrikeDocumentStore,
    ThunderstrikeJSONStore,
)

ROOT = Path(__file__).resolve().parent


def check_shared_formats(port: int) -> None:
    scope = uuid4().hex + ":हैलो"
    with Thunderstrike(f"127.0.0.1:{port}", insecure_plaintext=True) as db:
        docs = ThunderstrikeDocumentStore(db, namespace=scope)
        data = ThunderstrikeByteStore(db, namespace=scope)
        state = ThunderstrikeJSONStore(db, namespace=scope)
        docs.mset([("doc:α", Document(id="42", page_content="hello", metadata={"version": 1}))])
        data.mset([("binary", b"\xff\x00"), ("empty", b"")])
        state.mset([("json", {"status": "started"})])
        subprocess.run(["node", "interop.mjs", scope], cwd=ROOT / "node", check=True)
        expected = Document(id="42", page_content="hello", metadata={"version": 2})
        if docs.mget(["doc:α"]) != [expected] or state.mget(["json"]) != [{"status": "done"}]:
            raise AssertionError("Unable to read Node.js document or JSON state")
        if data.mget(["binary", "empty"]) != [b"", b"\xff\xff"]:
            raise AssertionError("Unable to read Node.js bytes")
        print("Python and Node.js shared-format checks passed")


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("Pass the path to the Rust mock_server binary")
    with subprocess.Popen([str(Path(sys.argv[1]).resolve()), "0"], stdout=subprocess.PIPE, text=True) as server:
        try:
            line = server.stdout.readline().strip()
            if not line:
                raise RuntimeError("The protocol test server exited before announcing a port")
            port = int(line.rsplit(":", 1)[1])
            os.environ["THUNDERSTRIKE_MOCK_PORT"] = str(port)
            subprocess.run(
                [sys.executable, "-m", "unittest", "discover", "-v", "-s", str(ROOT / "python/tests")],
                check=True,
            )
            subprocess.run(["node", "--test", "test.mjs"], check=True, cwd=ROOT / "node")
            check_shared_formats(port)
        finally:
            server.terminate()


if __name__ == "__main__":
    main()
