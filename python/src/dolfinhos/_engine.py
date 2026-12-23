"""O processo do motor: sobe junto com a aplicação, reinicia se cair e sai com ela."""

import json
import logging
import os
import subprocess
import threading
from pathlib import Path

log = logging.getLogger("dolfinhos")

ENGINE = Path(__file__).parent / "engine" / "engine.mjs"
READY = "DOLFINHOS_READY "
START_TIMEOUT = 60

# O motor não herda o resto: uma AI_API_KEY ou AUTH_* da aplicação mudaria a configuração dele sem querer.
INHERITED = (
    "PATH", "HOME", "LANG", "TZ", "TMPDIR", "TEMP", "TMP", "SYSTEMROOT", "USERPROFILE",
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "NODE_USE_ENV_PROXY", "NODE_EXTRA_CA_CERTS", "NODE_OPTIONS",
    "OPENAI_BASE_URL", "ANTHROPIC_BASE_URL",
)


class EngineError(RuntimeError):
    pass


def node_path() -> str:
    from nodejs_wheel import executable

    root = Path(executable.ROOT_DIR)
    return str(root / "node.exe" if os.name == "nt" else root / "bin" / "node")


class Engine:
    def __init__(self, env: dict[str, str]):
        self._env = {k: v for k in INHERITED if (v := os.environ.get(k)) is not None} | env
        self._process: subprocess.Popen | None = None
        self._ready = threading.Event()
        self._stopping = threading.Event()
        self._output: list[str] = []
        self.port: int | None = None

    def start(self, spec: dict) -> None:
        """Bloqueia até o motor atender. Lança com a mensagem dele se a configuração estiver errada."""
        self._spec = json.dumps(spec) + "\n"
        self._stopping.clear()
        self._ready.clear()
        self._output.clear()
        self.port = None
        self._spawn()
        threading.Thread(target=self._watch, name="dolfinhos", daemon=True).start()
        started = self._ready.wait(START_TIMEOUT)
        if self.port is None:
            self.stop()
            raise EngineError("O Dolfinhos não subiu" + (":\n" + "\n".join(self._output[-20:]) if started else f" em {START_TIMEOUT} s."))

    def stop(self) -> None:
        self._stopping.set()
        process = self._process
        if not process or process.poll() is not None:
            return
        try:
            process.stdin.close()  # o motor termina o que está fazendo e sai
        except OSError:
            pass
        try:
            process.wait(8)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()

    def _spawn(self) -> None:
        if not ENGINE.exists():
            raise EngineError("O motor não está no pacote. No repositório, rode: pnpm build:engine")
        self._process = subprocess.Popen(
            [node_path(), str(ENGINE)],
            env=self._env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        try:
            self._process.stdin.write(self._spec)
            self._process.stdin.flush()
        except OSError:
            pass  # morreu ao subir: a saída dele diz por quê

    def _watch(self) -> None:
        delay = 1
        while True:
            for line in self._process.stdout:
                line = line.rstrip()
                if line.startswith(READY):
                    self.port = json.loads(line[len(READY):])["port"]
                    self._ready.set()
                    delay = 1
                elif line:
                    if not self._ready.is_set():
                        self._output.append(line)
                    log.info(line)
            code = self._process.wait()
            if self._stopping.is_set() or not self._ready.is_set():
                self._ready.set()  # não subiu: solta o start(), que vê a porta vazia
                return
            log.error("O motor do Dolfinhos caiu (código %s). Subindo de novo em %s s.", code, delay)
            if self._stopping.wait(delay):
                return
            delay = min(delay * 2, 30)
            try:
                self._spawn()
            except OSError:
                log.exception("Não consegui subir o motor do Dolfinhos.")
                return
            if self._stopping.is_set():  # a aplicação parou no meio da subida
                self.stop()
