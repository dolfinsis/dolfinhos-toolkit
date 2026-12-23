"""Dolfinhos para FastAPI: a IA usa as rotas que a aplicação já tem."""

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import os
import secrets
import time
from collections.abc import AsyncIterator, Callable, Iterable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Annotated, Any, Literal

import anyio
import httpx
from fastapi import Depends, FastAPI, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from fastapi.routing import APIRoute

from ._engine import Engine, EngineError

__all__ = ["Dolfinhos", "EngineError", "ServiceCall", "User", "service_call"]

log = logging.getLogger("dolfinhos")

PREFIX = "/dolfinhos"
MAX_BODY = 2 * 1024 * 1024  # o mesmo limite do motor
METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"]
# Só valem entre este processo e o motor dele, e mudam a cada subida.
_IDENTITY_SECRET = secrets.token_urlsafe(48)
_CALL_TOKEN = secrets.token_urlsafe(48)

_HOP_BY_HOP = {b"connection", b"keep-alive", b"proxy-authenticate", b"proxy-authorization", b"te", b"trailer", b"transfer-encoding", b"upgrade"}
# Os dois últimos quem escreve somos nós: vindos de fora, seriam uma identidade forjada.
_NOT_FORWARDED = _HOP_BY_HOP | {b"host", b"content-length", b"x-dolfinhos-identity", b"x-forwarded-prefix"}


@dataclass(frozen=True)
class User:
    """Quem está pedindo. ``tenant_id`` separa os dados de cada empresa: informe sempre que houver mais de uma."""

    id: str | int
    tenant_id: str | int | None = None
    roles: Iterable[str] = ()


@dataclass(frozen=True)
class ServiceCall:
    """Uma chamada da agenda ou de um operador, sem pessoa logada."""

    tenant_id: str | None


def service_call(request: Request) -> ServiceCall | None:
    """Reconhece as chamadas que o próprio Dolfinhos faz sem uma pessoa (agenda, automações, operadores).

    Use na sua autenticação, antes de recusar por falta de login. Para qualquer outra requisição, devolve ``None``.
    """
    sent = request.headers.get("authorization", "").encode()
    if not hmac.compare_digest(sent, f"Bearer {_CALL_TOKEN}".encode()):
        return None
    return ServiceCall(tenant_id=request.headers.get("x-tenant-id"))


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _sign(user: User) -> str:
    claims = {
        "sub": str(user.id),
        "tenant_id": None if user.tenant_id is None else str(user.tenant_id),
        "roles": [str(r) for r in user.roles],
        "exp": int(time.time()) + 60,
    }
    body = ".".join(_b64(json.dumps(part).encode()) for part in ({"alg": "HS256", "typ": "JWT"}, claims))
    return f"{body}.{_b64(hmac.new(_IDENTITY_SECRET.encode(), body.encode(), hashlib.sha256).digest())}"


class Dolfinhos:
    """Liga o Dolfinhos a uma aplicação FastAPI. Os endereços ficam em ``/dolfinhos`` e o Studio em ``/dolfinhos/studio``.

    ``user`` é uma dependência do FastAPI que devolve ``User`` (ou ``None``, que responde 401).
    """

    def __init__(
        self,
        app: FastAPI,
        *,
        user: Callable[..., Any],
        provider: Literal["anthropic", "openai", "deepseek"] | None = None,
        api_key: str | None = None,
        model: str | None = None,
        secret: str | None = None,
        database_url: str | None = None,
        admin_roles: Iterable[str] = ("ADMIN",),
        description: str | None = None,
        include_tags: Iterable[str] = (),
        read_only: bool = False,
        app_url: str | None = None,
    ):
        if isinstance(admin_roles, str) or isinstance(include_tags, str):
            raise TypeError("admin_roles e include_tags são listas, não texto.")
        if not secret and not (provider and api_key and model):
            raise ValueError("Informe provider, api_key e model (ou secret, para cada empresa cadastrar a própria chave no Studio).")
        env = {
            "DOLFINHOS_EMBEDDED_SECRET": _IDENTITY_SECRET,
            "APP_SERVICE_TOKEN": _CALL_TOKEN,
            "APP_BASE_URL": app_url or f"http://127.0.0.1:{os.environ.get('PORT', '8000')}",
            "APP_DESCRIPTION": description or app.title,
            "APP_INCLUDE_TAGS": ",".join(include_tags),
            "APP_READ_ONLY": "true" if read_only else "false",
            "ADMIN_ROLES": ",".join(admin_roles),
        }
        optional = {
            "AI_PROVIDER": provider,
            "AI_API_KEY": api_key,
            "AI_MODEL": model,
            "DOLFINHOS_SECRET": secret,
            # O SQLAlchemy põe o driver no endereço (postgresql+asyncpg://); o motor não usa.
            "DATABASE_URL": database_url and "postgresql://" + database_url.split("://", 1)[-1],
        }
        self._app = app
        self._app_url = app_url
        self._env = env
        self._engine = Engine(env | {k: v for k, v in optional.items() if v})
        self._client: httpx.AsyncClient | None = None

        async def studio(request: Request) -> Response:
            return await self._forward(request, None)  # a página é pública; os dados que ela pede passam pelo login

        async def api(request: Request, who: Annotated[Any, Depends(user)]) -> Response:
            if who is not None and not isinstance(who, User):
                raise TypeError(f"A função user do Dolfinhos precisa devolver dolfinhos.User ou None, e devolveu {type(who).__name__}.")
            return await self._forward(request, who)

        # Direto na lista, e não por app.add_api_route: as dependências globais da aplicação barrariam a página do Studio.
        for path, endpoint, methods in (
            (f"{PREFIX}/studio", studio, ["GET"]),
            (f"{PREFIX}/studio/assets/{{file}}", studio, ["GET"]),
            (PREFIX, api, METHODS),
            (f"{PREFIX}/{{path:path}}", api, METHODS),
        ):
            app.router.routes.append(APIRoute(path, endpoint, methods=methods, include_in_schema=False, response_model=None, dependency_overrides_provider=app))

        inner = app.router.lifespan_context

        @asynccontextmanager
        async def lifespan(target: Any) -> AsyncIterator[Any]:
            async with inner(target) as state:
                await self._start()
                try:
                    yield state
                finally:
                    await self._stop()

        app.router.lifespan_context = lifespan

    async def _start(self) -> None:
        await asyncio.to_thread(self._engine.start, self._app.openapi())
        # Sem limite de conexões nem de leitura: a conversa e os avisos ao vivo ficam abertos.
        # O Node fecha conexão parada em 5 s; soltar antes evita escrever numa que acabou de fechar.
        self._client = httpx.AsyncClient(
            timeout=httpx.Timeout(None, connect=5), limits=httpx.Limits(max_connections=None, keepalive_expiry=2), trust_env=False
        )

    async def _stop(self) -> None:
        if self._client:
            await self._client.aclose()
        await asyncio.to_thread(self._engine.stop)

    def _check_port(self, request: Request) -> None:
        """A aplicação não sabe em que porta o uvicorn a pôs: avisa quando o palpite não bate."""
        server = request.scope.get("server")
        if self._app_url is None and server and server[1]:
            self._app_url = self._env["APP_BASE_URL"]
            if not self._app_url.endswith(f":{server[1]}"):
                log.warning("A aplicação atende na porta %s, mas o Dolfinhos vai chamá-la em %s. Passe app_url=\"http://127.0.0.1:%s\".", server[1], self._app_url, server[1])

    async def _forward(self, request: Request, user: User | None) -> Response:
        self._check_port(request)
        if self._client is None:
            raise EngineError("O Dolfinhos sobe com a aplicação (lifespan). Em testes, use `with TestClient(app)`.")
        content = bytearray()
        async for chunk in request.stream():
            content += chunk
            if len(content) > MAX_BODY:
                return JSONResponse({"message": "O conteúdo passa de 2 MB."}, status_code=413)
        headers = [(k, v) for k, v in request.headers.raw if k not in _NOT_FORWARDED]
        if user is not None:
            headers.append((b"x-dolfinhos-identity", _sign(user).encode()))
        if root := request.scope.get("root_path"):
            headers.append((b"x-forwarded-prefix", root.encode()))
        # O caminho como veio: um id com %2F não pode virar duas partes.
        raw = request.scope.get("raw_path") or request.url.path.encode()
        path = PREFIX.encode() + raw[raw.index(PREFIX.encode()) + len(PREFIX):].split(b"?", 1)[0]
        url = httpx.URL(scheme="http", host="127.0.0.1", port=self._engine.port, raw_path=path + (b"?" + q if (q := request.scope["query_string"]) else b""))
        try:
            upstream = await self._client.send(self._client.build_request(request.method, url, headers=headers, content=bytes(content) or None), stream=True)
        except httpx.TransportError:
            return JSONResponse({"message": "O assistente está reiniciando. Tente de novo em instantes."}, status_code=503)

        async def body() -> AsyncIterator[bytes]:
            try:
                async for chunk in upstream.aiter_raw():
                    yield chunk
            finally:
                with anyio.CancelScope(shield=True):  # a pessoa fechou a página: avisa o motor mesmo assim
                    await upstream.aclose()

        response = StreamingResponse(body(), status_code=upstream.status_code)
        response.raw_headers = [(k.lower(), v) for k, v in upstream.headers.raw if k.lower() not in _HOP_BY_HOP]
        return response
