# Dolfinhos for Java

Dolfinhos adds an AI assistant to a Spring Boot application you already have. The assistant works through your existing routes, signed in as the person who is asking. Reading is free, and any change asks for approval unless a rule says otherwise. Everything goes to the audit log.

```xml
<dependency>
  <groupId>com.dolfinsis</groupId>
  <artifactId>dolfinhos-spring-boot-starter</artifactId>
  <version>0.7.0</version>
</dependency>
```

Your routes are read through [springdoc](https://springdoc.org). If your application doesn't use it yet, add it too:

```xml
<dependency>
  <groupId>org.springdoc</groupId>
  <artifactId>springdoc-openapi-starter-webmvc-api</artifactId>
  <version>2.10.2</version> <!-- Spring Boot 3. On Boot 4, use 3.3.0 -->
</dependency>
```

The engine comes in the jar and runs alongside your application. It uses Node 20 or later from your `PATH`. If there is none, it downloads one from nodejs.org on the first start, checks the hash and keeps it in `~/.cache/dolfinhos`.

## Set it up

In `application.properties`:

```properties
dolfinhos.provider=anthropic
dolfinhos.api-key=${ANTHROPIC_API_KEY}
dolfinhos.model=claude-sonnet-5-5
```

Then declare a bean that says who the person is, based on the login your application already has:

```java
@Bean
DolfinhosUserResolver currentUser() {
    return request -> {
        Authentication login = SecurityContextHolder.getContext().getAuthentication();
        if (login == null || !(login.getPrincipal() instanceof AppUser user)) return null; // 401
        return new DolfinhosUser(user.getId(), user.getCompanyId(), user.getRoles());
    };
}
```

In Spring Security, let Dolfinhos answer for `/dolfinhos/**`. The Studio page is public, and every data request it makes goes through the bean above:

```java
http.authorizeHttpRequests(auth -> auth
        .requestMatchers("/dolfinhos/**").permitAll()
        .anyRequest().authenticated())
    .csrf(csrf -> csrf
        .ignoringRequestMatchers("/dolfinhos/**")      // it refuses requests from other sites
        .ignoringRequestMatchers(Dolfinhos::isCall));  // the calls it makes to your application
```

The rest of your application stays protected as before. If CSRF is already off, you can skip that part.

Start your application and open `http://localhost:8080/dolfinhos/studio`. If your login uses tokens, pass yours after the `#`: `/dolfinhos/studio#token=<token>`.

Login, sign-up, webhook and health routes don't become actions. The AI reads each route's `@Operation(summary, description)`, so it pays to write them well.

## Options

| Property | What it does |
| --- | --- |
| `dolfinhos.provider`, `api-key`, `model` | The assistant's model (`anthropic`, `openai` or `deepseek`) |
| `dolfinhos.secret` | At least 32 characters. Lets each company save its own AI key in the Studio |
| `dolfinhos.database-url` | `postgresql://user:password@host/database`. Without it, conversations, rules and audit stay in memory and disappear on restart |
| `dolfinhos.admin-roles` | Who manages the AI. Default: `ADMIN` |
| `dolfinhos.app-url` | Where your application listens. Default: `http://127.0.0.1:<port>` plus the context path |
| `dolfinhos.description` | One sentence about your application, for the assistant |
| `dolfinhos.include-tags` | Use only the routes with these tags |
| `dolfinhos.read-only` | Use only the routes that read data |
| `dolfinhos.node-path` | A specific Node executable |
| `dolfinhos.enabled` | `false` turns it off, which is useful in your application's tests |

**If your application serves more than one company, always set the `tenantId` of `DolfinhosUser`.** Users who arrive without one share rules, memory and approvals with each other.

## Schedules and operators

These work without anyone signed in. For them to call your routes, recognize their requests in your login filter:

```java
Dolfinhos.serviceCall(request).ifPresent(call -> authenticateAsService(call.tenantId()));
```

Without this, conversations and approvals still work, but scheduled work gets a 401.

## In production

- **Set `dolfinhos.database-url` if you run more than one instance.** Each one starts its own engine, and they don't share what is in memory.
- **Put Node in your image.** That way startup doesn't depend on the network. On Alpine it is required: `apk add nodejs`.
- **Turn off proxy buffering for `/dolfinhos`.** Conversations arrive in pieces (SSE).

## Limits

- It needs Java 17 or later and Spring Boot 3 or 4 with Spring MVC. WebFlux and Quarkus are not supported yet.
- It is tested on Linux. We haven't run the tests on macOS or Windows yet.
- Applications that split their OpenAPI into groups (`GroupedOpenApi`) don't work yet.
- The Studio is in English or Portuguese, following the browser language. Server messages are in Brazilian Portuguese for now.

Rules, approvals, memory and operators work the same in the NestJS, Python and Java versions. See the [documentation](https://github.com/dolfinsis/dolfinhos-toolkit#documentation).
