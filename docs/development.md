# Working on the toolkit

For anyone changing the code in this repository.

## Run and test

You need Node 22 or later and pnpm.

```bash
pnpm install
```

```bash
pnpm build
```

```bash
pnpm test
```

The tests use a simulated model and need no API key. The Postgres tests run when `DOLFINHOS_TEST_DATABASE_URL` points to a disposable database:

```bash
docker run --rm -d --name dolfinhos-pg-test -e POSTGRES_PASSWORD=test -p 55432:5432 postgres:17-alpine
```

```bash
DOLFINHOS_TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/postgres pnpm test
```

To try your changes in an application before publishing, `scripts/pack-into.sh <backend> [frontend]` puts the tarball in `<app>/vendor/dolfinhos/` and installs it as a `file:` dependency.

## Installation test

This packs Dolfinhos the way it will be published and installs it in real applications. The NestJS, Python and Java ones hold a conversation with a fake AI; the `init`, Vite and Next.js ones are built. It catches what the other tests don't see: a version conflict, a missing type, a file left out of the package.

```bash
pnpm build && pnpm test:instalacao
```

| Language | Applications |
| --- | --- |
| npm | NestJS 11 with Zod 3 and AI SDK 5, NestJS 11 with `class-validator` and Jest, NestJS 12 in ESM (all three on Node 20, 22 and 24), `npx dolfinhos init` with pnpm and Postgres, React with Vite, and Next.js |
| Python | FastAPI 0.115 on Python 3.10 and the current one on Python 3.14 |
| Java | Spring Boot 3 and 4 |

It takes about a minute and a half and needs internet access, `uv`, Maven and Java 17 or later. If Maven isn't on your PATH, set `MVN=/path/to/mvn`. To run only part of it, use `pnpm test:instalacao --so npm,python`. Nothing is installed in the project or in `~/.m2`. The applications go to a temporary folder, which is deleted at the end and kept if something fails.

They live in `tests/instalacao/`. Their dependencies accept new versions on purpose: if a library releases something that breaks Dolfinhos, this test fails before a user complains.

## Python and Java packages

Their engine is `@dolfinhos/standalone` in a single file. Generate it again after changing any package (the result stays out of git):

```bash
pnpm build && pnpm build:engine
```

```bash
cd python && uv venv && uv pip install -e . --group dev && .venv/bin/python -m pytest
```

```bash
cd java && mvn test && mvn test -Pboot4
```

The tests start a real application with the real engine and a fake AI provider. The starter's Node download is only tested with `-Ddolfinhos.test.download=true`.

## Publishing

One package goes to npm: `dolfinhos`. The others in `packages/` are private. The `packages/dolfinhos` build joins them all, with the AI SDK and Zod inside, and fails if an import remains that the application wouldn't have. You need to be logged in to npm (`npm login`).

```bash
pnpm release:check
```

```bash
pnpm release
```

The first one builds, tests, checks the installation in the three languages and simulates the publication. The second one builds, tests and checks the installation again, then really publishes.

- **Check `git status` first.** An untracked folder in the repository blocks pnpm's check.
- **Run `pnpm audit` here.** The AI SDK is bundled, so `npm audit` in the application can't see it. Publish a new version when it gets a security fix.
- **Wait a few minutes after publishing.** npm can take a while to show the new version. Until then, `init` fails during the installation without changing the project.

### Python and Java

The versions in `python/pyproject.toml` and `java/pom.xml` must match the npm one, and `build:engine` refuses to run if they don't. Update the version in the `pom.xml` snippets of `java/README.md`, `README.md` and `docs/getting-started.md` too. Run `build:engine` before packaging.

- **PyPI:** create the account and a token, then run `uv build` and `uv publish` in `python/`.
- **Maven Central:** create the account at central.sonatype.com, add the `com.dolfinsis` namespace and put the code the site shows in a TXT record in the DNS of `dolfinsis.com`. You only do this once. With the GPG key published and the token in `settings.xml` (server `central`), run `mvn clean deploy -Prelease` in `java/`, without `-B`, which stops GPG from asking for the password. This only uploads the package: check it under Deployments on the site and click Publish. If it fails with "Could not find a public key", wait until `keyserver.ubuntu.com` answers for the key every time and upload again.

## Roadmap

Done:

- discovered capabilities, layered rules, approvals, audit and the CLI;
- the orchestrator, operators, customer bots and automations;
- knowledge base, long-term and process memory;
- schedules, a durable queue, the task board and live notices across instances;
- usage and costs, analysis queries, reports, OpenTelemetry and evaluations;
- the Studio, the OpenAPI importer, the MCP client and the MCP server;
- installation with one command in NestJS, and a single npm package;
- the FastAPI package (`pip install dolfinhos`), with the engine inside;
- the Spring Boot package (`dolfinhos-spring-boot-starter`, on Maven Central), with the engine inside.

NestJS, Python and Java are the focus. Other languages use the separate server. The original plan for operators is in [proposta-operadores-virtuais.md](proposta-operadores-virtuais.md), in Portuguese.
