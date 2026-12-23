"""O pacote de ponta a ponta: uma aplicação FastAPI de verdade, o motor de verdade e um provedor de IA de mentira."""

import json
import os
import signal
import subprocess
import sys
import textwrap
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Annotated

import httpx
import pytest
import uvicorn
from fastapi import Depends, FastAPI, Header, HTTPException, Request

from dolfinhos import Dolfinhos, EngineError, User, service_call

PEOPLE = {"ana": User("ana", "loja-1", ["ADMIN"]), "bia": User("bia", "loja-2", ["ADMIN"]), "caio": User("caio", "loja-1", ["VENDEDOR"])}


class FakeAI(BaseHTTPRequestHandler):
    """Pede a ferramenta citada na mensagem ("usa: nome {json}") e, com o resultado em mãos, responde com ele."""

    protocol_version = "HTTP/1.0"

    def do_POST(self):
        messages = json.loads(self.rfile.read(int(self.headers["content-length"])))["messages"]
        last = messages[-1]
        if last["role"] == "user" and "usa: " in str(last["content"]):
            text = last["content"] if isinstance(last["content"], str) else last["content"][0]["text"]
            name, args = text.split("usa: ")[1].split(" ", 1)
            delta = {"tool_calls": [{"index": 0, "id": f"c{time.time_ns()}", "type": "function", "function": {"name": name, "arguments": args}}]}
            finish = "tool_calls"
        else:
            delta, finish = {"content": f"Resultado: {last['content']}"}, "stop"
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        for d, f in ((delta, None), ({}, finish)):
            chunk = {"id": "1", "object": "chat.completion.chunk", "created": 1, "model": "m", "choices": [{"index": 0, "delta": d, "finish_reason": f}]}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")

    def log_message(self, *_):
        pass


def current_user(request: Request, authorization: Annotated[str, Header()] = "") -> User:
    if call := service_call(request):
        return User("servico", call.tenant_id)
    assert request.app.state.pronto  # o estado da aplicação chega às dependências
    person = PEOPLE.get(authorization.removeprefix("Bearer "))
    if not person:
        raise HTTPException(401, "Entre de novo.")
    return person


def build(port: int, **options) -> tuple[FastAPI, Dolfinhos, list]:
    app = FastAPI(title="Loja", dependencies=[Depends(current_user)])  # login global: não pode barrar a página do Studio
    app.state.pronto = True
    seen: list = []
    dolfinhos = Dolfinhos(app, user=current_user, provider="openai", api_key="k", model="m", app_url=f"http://127.0.0.1:{port}", **options)

    @app.get("/pedidos", operation_id="listar_pedidos", summary="Lista os pedidos")
    def list_orders(user: Annotated[User, Depends(current_user)]):
        seen.append(("listar", user.id))
        return [{"id": 1, "empresa": user.tenant_id}]

    @app.post("/pedidos", operation_id="criar_pedido", summary="Cria um pedido")
    def create_order(body: dict[str, str], request: Request, user: Annotated[User, Depends(current_user)]):
        seen.append(("criar", user.id, request.headers.get("idempotency-key")))
        return {"ok": True}

    return app, dolfinhos, seen


def free_port() -> int:
    import socket

    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture(scope="module")
def ai():
    server = ThreadingHTTPServer(("127.0.0.1", 0), FakeAI)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    os.environ["OPENAI_BASE_URL"] = f"http://127.0.0.1:{server.server_port}/v1"
    yield
    server.shutdown()


@pytest.fixture(scope="module")
def shop(ai):
    port = free_port()
    app, dolfinhos, seen = build(port)
    server = uvicorn.Server(uvicorn.Config(app, port=port, log_level="warning", root_path="/api"))
    thread = threading.Thread(target=server.run)
    thread.start()
    while not server.started:
        assert thread.is_alive(), "a aplicação não subiu"
        time.sleep(0.05)
    with httpx.Client(base_url=f"http://127.0.0.1:{port}", timeout=20) as client:
        client.dolfinhos, client.seen = dolfinhos, seen
        yield client
    server.should_exit = True
    thread.join(15)
    assert dolfinhos._engine._process.poll() is not None, "o motor ficou de pé depois da aplicação"


def as_(name: str, **extra) -> dict:
    return {"authorization": f"Bearer {name}", **extra}


def events(response: httpx.Response) -> list[dict]:
    assert response.status_code == 200, response.text
    return [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]


def test_consulta_com_o_login_da_pessoa(shop):
    out = events(shop.post("/dolfinhos", headers=as_("ana"), json={"message": "usa: listar_pedidos {}"}))
    assert "loja-1" in json.dumps(out)
    assert shop.seen[-1] == ("listar", "ana")


def test_alteracao_espera_aprovacao_e_leva_chave(shop):
    before = len(shop.seen)
    out = events(shop.post("/dolfinhos", headers=as_("ana"), json={"message": 'usa: criar_pedido {"body":{"item":"café"}}'}))
    asked = next(e for e in out if e["type"] == "tool.approval_required")
    assert len(shop.seen) == before
    session = next(e["sessionId"] for e in out if "sessionId" in e)
    events(shop.post("/dolfinhos", headers=as_("ana"), json={"sessionId": session, "approval": {"executionId": asked["executionId"], "approved": True}}))
    assert shop.seen[-1][:2] == ("criar", "ana") and shop.seen[-1][2]
    # Outra empresa não vê a conversa.
    assert shop.get("/dolfinhos", params={"sessionId": session}, headers=as_("ana")).status_code == 200
    assert shop.get("/dolfinhos", params={"sessionId": session}, headers=as_("bia")).status_code == 404


def test_login_papeis_e_identidade_forjada(shop):
    assert shop.get("/dolfinhos/settings").json() == {"detail": "Entre de novo."}
    assert shop.get("/dolfinhos/settings", headers=as_("caio")).status_code == 403
    assert shop.get("/dolfinhos/settings", headers=as_("caio", **{"x-dolfinhos-identity": "a.b.c"})).status_code == 403
    assert shop.get("/dolfinhos/settings", headers=as_("ana")).status_code == 200
    # O motor, direto na porta dele, não aceita quem não vem assinado.
    engine = f"http://127.0.0.1:{shop.dolfinhos._engine.port}"
    assert httpx.get(f"{engine}/dolfinhos/settings", headers=as_("ana")).status_code == 401


def test_chamada_sem_pessoa_e_reconhecida(shop):
    import dolfinhos

    assert shop.get("/pedidos", headers={"authorization": f"Bearer {dolfinhos._CALL_TOKEN}", "x-tenant-id": "loja-2"}).json() == [{"id": 1, "empresa": "loja-2"}]
    assert shop.get("/pedidos", headers={"authorization": "Bearer outro", "x-tenant-id": "loja-2"}).status_code == 401


def test_studio_abre_sem_login_e_com_o_caminho_base(shop):
    page = shop.get("/dolfinhos/studio")
    assert page.status_code == 200 and 'data-endpoint="/api/dolfinhos"' in page.text and "Loja" in page.text
    assert shop.get("/dolfinhos/studio/assets/studio.js").status_code == 200
    assert "dolfinhos" not in shop.get("/openapi.json").text


def test_pedido_de_outro_site_e_corpo_grande(shop):
    cookie = {"cookie": "sessao=1", "sec-fetch-site": "cross-site"}
    assert httpx.post(f"http://127.0.0.1:{shop.dolfinhos._engine.port}/dolfinhos", headers=cookie, json={}).status_code == 403
    assert shop.post("/dolfinhos", headers=as_("ana"), content=b"x" * (2 * 1024 * 1024 + 1)).status_code == 413


def test_avisos_ao_vivo_chegam_na_hora(shop):
    with shop.stream("GET", "/dolfinhos/stream", headers=as_("ana")) as live:
        assert live.status_code == 200 and live.headers["content-type"].startswith("text/event-stream")
        lines = live.iter_lines()
        shop.post("/dolfinhos/board", headers=as_("ana"), json={"title": "Ligar para o cliente"}).raise_for_status()
        assert any(line == "event: board.changed" for line in lines)


def test_motor_que_cai_volta(shop):
    engine = shop.dolfinhos._engine
    old = engine._process.pid
    os.kill(old, signal.SIGKILL)
    deadline = time.time() + 20
    while time.time() < deadline:
        if engine._process.pid != old and shop.get("/dolfinhos/settings", headers=as_("ana")).status_code == 200:
            return
        time.sleep(0.2)
    pytest.fail("o motor não voltou")


def test_configuracao_errada_diz_o_que_corrigir():
    with pytest.raises(ValueError, match="provider, api_key e model"):
        Dolfinhos(FastAPI(), user=lambda: None)
    app = FastAPI()
    Dolfinhos(app, user=lambda: None, secret="curto")
    from fastapi.testclient import TestClient

    with pytest.raises(EngineError, match="DOLFINHOS_SECRET precisa de pelo menos 32"):
        with TestClient(app):
            pass


def test_motor_sai_quando_a_aplicacao_morre_de_repente(ai):
    code = textwrap.dedent("""
        import time
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from dolfinhos import Dolfinhos
        app = FastAPI()
        d = Dolfinhos(app, user=lambda: None, provider="openai", api_key="k", model="m")
        with TestClient(app):
            print(d._engine._process.pid, flush=True)
            time.sleep(60)
    """)
    parent = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True)
    child = int(parent.stdout.readline())
    parent.kill()
    parent.wait()
    deadline = time.time() + 10
    while time.time() < deadline:
        try:
            os.kill(child, 0)
        except ProcessLookupError:
            return
        time.sleep(0.1)
    os.kill(child, signal.SIGKILL)
    pytest.fail("o motor ficou órfão")
