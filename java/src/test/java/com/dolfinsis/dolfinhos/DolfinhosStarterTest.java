package com.dolfinsis.dolfinhos;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import jakarta.servlet.FilterChain;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.filter.OncePerRequestFilter;

/** O starter de ponta a ponta: Spring Boot com Spring Security e CSRF, o motor de verdade e um provedor de IA de mentira. */
class DolfinhosStarterTest {
    static final List<String> seen = new CopyOnWriteArrayList<>();
    static final HttpClient http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build();
    static HttpServer ai;
    static ConfigurableApplicationContext app;
    static String base;

    @SpringBootConfiguration
    @EnableAutoConfiguration
    @Import(Orders.class)
    static class Shop {
        @Bean
        DolfinhosUserResolver who() {
            return request -> {
                Authentication auth = SecurityContextHolder.getContext().getAuthentication();
                if (auth == null || !(auth.getPrincipal() instanceof String[] who)) return null;
                return new DolfinhosUser(who[0], who[1], auth.getAuthorities().stream().map(a -> a.getAuthority().replace("ROLE_", "")).toList());
            };
        }

        @Bean
        SecurityFilterChain security(HttpSecurity http) throws Exception {
            return http.csrf(csrf -> csrf.ignoringRequestMatchers("/dolfinhos/**").ignoringRequestMatchers(Dolfinhos::isCall))
                    .authorizeHttpRequests(auth -> auth.requestMatchers("/dolfinhos/**").permitAll().anyRequest().authenticated())
                    .addFilterBefore(new Login(), UsernamePasswordAuthenticationFilter.class)
                    .build();
        }
    }

    /** Login de mentira: "Bearer nome/empresa/PAPEL". */
    static class Login extends OncePerRequestFilter {
        @Override
        protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain) throws java.io.IOException, jakarta.servlet.ServletException {
            String header = request.getHeader("authorization");
            String[] parts = Dolfinhos.serviceCall(request).map(call -> new String[] {"servico", call.tenantId(), "ADMIN"})
                    .orElseGet(() -> header == null ? new String[0] : header.replace("Bearer ", "").split("/"));
            if (parts.length == 3) {
                SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(parts, null, List.of(new SimpleGrantedAuthority("ROLE_" + parts[2]))));
            }
            chain.doFilter(request, response);
        }
    }

    @RestController
    static class Orders {
        @GetMapping("/pedidos")
        List<Map<String, String>> listarPedidos(Authentication auth) {
            String[] who = (String[]) auth.getPrincipal();
            seen.add("listar " + who[0]);
            return List.of(Map.of("id", "1", "empresa", who[1]));
        }

        @PostMapping("/pedidos")
        Map<String, Boolean> criarPedido(@RequestBody Map<String, String> body, Authentication auth, HttpServletRequest request) {
            seen.add("criar " + ((String[]) auth.getPrincipal())[0] + " " + (request.getHeader("idempotency-key") != null));
            return Map.of("ok", true);
        }

        @GetMapping("/**")
        String resto() {
            return "página da aplicação";
        }
    }

    @BeforeAll
    static void start() throws Exception {
        // Pede a ferramenta citada na mensagem ("usa: nome {json}") e, com o resultado em mãos, responde com ele.
        ai = HttpServer.create(new InetSocketAddress("127.0.0.1", Integer.parseInt(System.getenv("OPENAI_BASE_URL").replaceAll(".*:(\\d+)/.*", "$1"))), 0);
        ai.setExecutor(Executors.newCachedThreadPool());
        ai.createContext("/", exchange -> {
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            String last = body.substring(body.lastIndexOf("{\"role\""));
            Matcher use = Pattern.compile("usa: (\\w+) (\\{.*?})\"").matcher(last);
            String delta = last.startsWith("{\"role\":\"user\"") && use.find()
                    ? "{\"tool_calls\":[{\"index\":0,\"id\":\"c" + System.nanoTime() + "\",\"type\":\"function\",\"function\":{\"name\":\"" + use.group(1) + "\",\"arguments\":\"" + use.group(2) + "\"}}]}"
                    : "{\"content\":\"Pronto.\"}";
            String chunk = "data: {\"id\":\"1\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":%s,\"finish_reason\":%s}]}\n\n";
            byte[] out = (chunk.formatted(delta, "null") + chunk.formatted("{}", delta.contains("tool_calls") ? "\"tool_calls\"" : "\"stop\"") + "data: [DONE]\n\n").getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("content-type", "text/event-stream");
            exchange.sendResponseHeaders(200, out.length);
            exchange.getResponseBody().write(out);
            exchange.close();
        });
        ai.start();
        app = run("--dolfinhos.provider=openai", "--dolfinhos.api-key=k", "--dolfinhos.model=m");
        base = "http://127.0.0.1:" + app.getEnvironment().getProperty("local.server.port") + "/loja";
    }

    @AfterAll
    static void stop() {
        app.close();
        ai.stop(0);
        assertThat(ProcessHandle.current().children().filter(p -> p.info().command().orElse("").contains("node")).toList()).isEmpty();
    }

    static ConfigurableApplicationContext run(String... args) {
        String[] all = java.util.Arrays.copyOf(args, args.length + 3);
        all[args.length] = "--server.port=0";
        all[args.length + 1] = "--server.servlet.context-path=/loja";
        all[args.length + 2] = "--spring.application.name=Loja \"do Zé\"";
        return SpringApplication.run(Shop.class, all);
    }

    static HttpResponse<String> call(String method, String path, String login, String body, String... headers) throws Exception {
        HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(base + path)).timeout(Duration.ofSeconds(20))
                .method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(body)).header("content-type", "application/json");
        if (login != null) request.header("authorization", "Bearer " + login);
        if (headers.length > 0) request.headers(headers);
        return http.send(request.build(), HttpResponse.BodyHandlers.ofString());
    }

    static String field(String json, String name) {
        Matcher match = Pattern.compile("\"" + name + "\":\"([^\"]+)\"").matcher(json);
        assertThat(match.find()).as("%s em %s", name, json).isTrue();
        return match.group(1);
    }

    static final String ANA = "ana/loja-1/ADMIN";

    @Test
    void consultaComOLoginDaPessoa() throws Exception {
        String out = call("POST", "/dolfinhos", ANA, "{\"message\":\"usa: listarPedidos {}\"}").body();
        assertThat(out).contains("loja-1").contains("Pronto.");
        assertThat(seen).contains("listar ana");
    }

    @Test
    void alteracaoEsperaAprovacaoPassaPeloCsrfELevaChave() throws Exception {
        String out = call("POST", "/dolfinhos", ANA, "{\"message\":\"usa: criarPedido {\\\"body\\\":{\\\"item\\\":\\\"café\\\"}}\"}").body();
        assertThat(out).contains("tool.approval_required");
        assertThat(seen).noneMatch(s -> s.startsWith("criar"));
        String session = field(out, "sessionId");
        String asked = out.substring(out.indexOf("tool.approval_required"));
        call("POST", "/dolfinhos", ANA, "{\"sessionId\":\"" + session + "\",\"approval\":{\"executionId\":\"" + field(asked, "executionId") + "\",\"approved\":true}}");
        assertThat(seen).contains("criar ana true");
        assertThat(call("GET", "/dolfinhos?sessionId=" + session, ANA, null).statusCode()).isEqualTo(200);
        assertThat(call("GET", "/dolfinhos?sessionId=" + session, "bia/loja-2/ADMIN", null).statusCode()).isEqualTo(404);
        // Fora do Dolfinhos, o CSRF da aplicação continua ligado.
        assertThat(call("POST", "/pedidos", ANA, "{}").statusCode()).isEqualTo(403);
    }

    @Test
    void loginPapeisEIdentidadeForjada() throws Exception {
        assertThat(call("GET", "/dolfinhos/settings", null, null).statusCode()).isEqualTo(401);
        assertThat(call("GET", "/dolfinhos/settings", "caio/loja-1/VENDEDOR", null, "x-dolfinhos-identity", "a.b.c").statusCode()).isEqualTo(403);
        assertThat(call("GET", "/dolfinhos/settings", ANA, null).statusCode()).isEqualTo(200);
        assertThat(DolfinhosHandler.quote("a\"b\\ç\n😀")).isEqualTo("\"a\\\"b\\\\ç\\u000a\\ud83d\\ude00\"");
    }

    @Test
    void chamadaSemPessoaEReconhecida() throws Exception {
        assertThat(call("GET", "/pedidos", Dolfinhos.CALL_TOKEN, null, "x-tenant-id", "loja-2").body()).contains("loja-2");
        assertThat(call("GET", "/pedidos", "outro", null, "x-tenant-id", "loja-2").statusCode()).isIn(401, 403);
    }

    @Test
    void studioAbreSemLoginComOCaminhoBase() throws Exception {
        HttpResponse<String> page = call("GET", "/dolfinhos/studio", null, null);
        assertThat(page.statusCode()).isEqualTo(200);
        assertThat(page.body()).contains("data-endpoint=\"/loja/dolfinhos\"");
        assertThat(page.headers().firstValue("content-security-policy")).isPresent();
        assertThat(call("GET", "/dolfinhos/studio/assets/studio.js", null, null).statusCode()).isEqualTo(200);
    }

    @Test
    void corpoGrandeERecusado() throws Exception {
        assertThat(call("POST", "/dolfinhos", ANA, "x".repeat(2 * 1024 * 1024 + 1)).statusCode()).isEqualTo(413);
    }

    @Test
    void avisosAoVivoChegamNaHora() throws Exception {
        HttpRequest live = HttpRequest.newBuilder(URI.create(base + "/dolfinhos/stream")).header("authorization", "Bearer " + ANA).build();
        HttpResponse<java.io.InputStream> response = http.send(live, HttpResponse.BodyHandlers.ofInputStream());
        assertThat(response.statusCode()).isEqualTo(200);
        try (BufferedReader lines = new BufferedReader(new InputStreamReader(response.body(), StandardCharsets.UTF_8))) {
            assertThat(call("POST", "/dolfinhos/board", ANA, "{\"title\":\"Ligar para o cliente\"}").statusCode()).isBetween(200, 201);
            String line = java.util.concurrent.CompletableFuture.supplyAsync(() -> lines.lines().filter(l -> l.equals("event: board.changed")).findFirst().orElse("")).get(10, java.util.concurrent.TimeUnit.SECONDS);
            assertThat(line).isNotEmpty();
        }
    }

    @Test
    void motorQueCaiVolta() throws Exception {
        int old = app.getBean(Engine.class).port();
        ProcessHandle.current().children().filter(p -> p.info().command().orElse("").contains("node")).forEach(ProcessHandle::destroyForcibly);
        long deadline = System.currentTimeMillis() + 20_000;
        while (System.currentTimeMillis() < deadline) {
            if (app.getBean(Engine.class).port() != old && call("GET", "/dolfinhos/settings", ANA, null).statusCode() == 200) return;
            Thread.sleep(200);
        }
        throw new AssertionError("o motor não voltou");
    }

    @Test
    void configuracaoErradaDizOQueCorrigir() {
        assertThatThrownBy(() -> run()).hasMessageContaining("dolfinhos.provider");
        assertThatThrownBy(() -> run("--dolfinhos.secret=curto")).hasMessageContaining("DOLFINHOS_SECRET precisa de pelo menos 32");
        run("--dolfinhos.enabled=false").close();
    }

    /** Baixa 50 MB: só com -Ddolfinhos.test.download=true. */
    @Test
    @EnabledIfSystemProperty(named = "dolfinhos.test.download", matches = "true")
    void baixaONodeEConfereOHash(@TempDir Path cache) throws Exception {
        Path node = NodeBinary.download(cache);
        Process process = new ProcessBuilder(node.toString(), "--version").start();
        assertThat(new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8)).startsWith("v24.");
        try (var files = Files.list(cache)) {
            assertThat(files.toList()).containsExactly(node);
        }
    }
}
