# Dolfinhos for Python

Dolfinhos adds an AI assistant to a FastAPI application you already have. The assistant works through your existing routes, signed in as the person who is asking. Reading is free, and any change asks for approval unless a rule says otherwise. Everything goes to the audit log.

```bash
pip install dolfinhos
```

You don't need to install Node or run another service. The engine comes in the package and runs alongside your application.

## Set it up

```python
import os

from dolfinhos import Dolfinhos, User
from fastapi import Depends, FastAPI

app = FastAPI(title="Store")


def current(user=Depends(logged_in_user)):  # the login dependency you already have
    return User(id=user.id, tenant_id=user.company_id, roles=user.roles)


Dolfinhos(
    app,
    user=current,
    provider="anthropic",  # or "openai", "deepseek"
    api_key=os.environ["ANTHROPIC_API_KEY"],
    model="claude-sonnet-5-5",
)
```

Start your application as usual and open `http://localhost:8000/dolfinhos/studio`. You can chat, approve actions and manage rules there. If your login uses tokens, pass yours after the `#`: `/dolfinhos/studio#token=<token>`.

Actions come from the OpenAPI schema that FastAPI generates. Login, sign-up, webhook and health routes are left out. The AI reads each route's `summary` and description, so it pays to write them well. To hide a route from the AI, use `openapi_extra={"x-dolfinhos": {"ignore": True}}`. The same field accepts `rules`, `effects`, `examples` and `risk`.

## Options

| Option | What it does |
| --- | --- |
| `user` | FastAPI dependency that returns a `User`, or `None` for a 401. Required |
| `provider`, `api_key`, `model` | The assistant's model. Required unless you set `secret` |
| `secret` | At least 32 characters. Lets each company save its own AI key in the Studio |
| `database_url` | Postgres. Without it, conversations, rules and audit stay in memory and disappear on restart |
| `admin_roles` | Who manages the AI. Default: `["ADMIN"]` |
| `app_url` | Where your application listens. Default: `http://127.0.0.1:8000`, or the port in `PORT` |
| `description` | One sentence about your application, for the assistant |
| `include_tags` | Use only the routes with these tags |
| `read_only` | Use only the routes that read data |

**If your application serves more than one company, always set `tenant_id`.** Users who arrive without one share rules, memory and approvals with each other.

## Schedules and operators

These work without anyone signed in. For them to call your routes, recognize their requests in your login:

```python
from dolfinhos import service_call


def logged_in_user(request: Request):
    if call := service_call(request):
        return service_user(company_id=call.tenant_id)
    ...  # your usual login
```

Without this, conversations and approvals still work, but scheduled work gets a 401.

## In production

- **Set `database_url` if you run more than one process** (`uvicorn --workers`, gunicorn, replicas). Each process starts its own engine, and they don't share what is in memory.
- **Allow for more memory per process.** The engine is a separate Node process.
- **Turn off proxy buffering for `/dolfinhos`.** Conversations arrive in pieces (SSE).

## Limits

- It needs FastAPI 0.115 or later and Python 3.10 or later. Django and Flask are not supported yet.
- Dolfinhos starts and stops with your application's `lifespan`. In tests, that only happens inside `with TestClient(app)`.
- It is tested on Linux. The bundled Node also supports macOS, Windows and Alpine, but we haven't run the tests there yet.
- The Studio is in English or Portuguese, following the browser language. Server messages are in Brazilian Portuguese for now.

Rules, approvals, memory and operators work the same in the NestJS, Python and Java versions. See the [documentation](https://github.com/dolfinsis/dolfinhos-toolkit#documentation).
