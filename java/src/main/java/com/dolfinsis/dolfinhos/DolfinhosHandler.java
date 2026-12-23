package com.dolfinsis.dolfinhos;

import jakarta.servlet.AsyncContext;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Collection;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Flow;
import java.util.stream.Collectors;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.HttpRequestHandler;

/** Repassa {@code /dolfinhos/**} ao motor, dizendo quem é a pessoa. Não segura uma thread enquanto a resposta fica aberta. */
final class DolfinhosHandler implements HttpRequestHandler {
    static final String PREFIX = "/dolfinhos";
    private static final Logger log = LoggerFactory.getLogger("dolfinhos");
    private static final int MAX_BODY = 2 * 1024 * 1024; // o mesmo limite do motor
    private static final Set<String> HOP_BY_HOP = Set.of("connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade");
    // Os dois últimos quem escreve somos nós: vindos de fora, seriam uma identidade forjada.
    private static final Set<String> NOT_FORWARDED = Set.of("host", "content-length", "expect", "x-dolfinhos-identity", "x-forwarded-prefix");

    private final Engine engine;
    private final DolfinhosUserResolver users;
    private final HttpClient client = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(5)).proxy(HttpClient.Builder.NO_PROXY).build();

    DolfinhosHandler(Engine engine, DolfinhosUserResolver users) {
        this.engine = engine;
        this.users = users;
    }

    @Override
    public void handleRequest(HttpServletRequest request, HttpServletResponse response) throws IOException {
        String uri = request.getRequestURI();
        int at = uri.indexOf(PREFIX, request.getContextPath().length());
        String prefix = uri.substring(0, at);
        String path = uri.substring(at);
        if (engine.port() == 0) {
            fail(response, 503, "O assistente ainda está subindo. Tente de novo em instantes.");
            return;
        }
        byte[] body = request.getInputStream().readNBytes(MAX_BODY + 1);
        if (body.length > MAX_BODY) {
            fail(response, 413, "O conteúdo passa de 2 MB.");
            return;
        }

        HttpRequest.Builder forward;
        try {
            String query = request.getQueryString();
            forward = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + engine.port() + path + (query == null ? "" : "?" + query)));
        } catch (IllegalArgumentException e) {
            fail(response, 400, "Endereço inválido.");
            return;
        }
        forward.method(request.getMethod(), body.length == 0 ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofByteArray(body));
        for (String name : Collections.list(request.getHeaderNames())) {
            String lower = name.toLowerCase(Locale.ROOT);
            if (HOP_BY_HOP.contains(lower) || NOT_FORWARDED.contains(lower)) continue;
            for (String value : Collections.list(request.getHeaders(name))) forward.header(name, value);
        }
        if (!prefix.isEmpty()) forward.header("x-forwarded-prefix", prefix);
        // A página do Studio é pública; os dados que ela pede passam pelo login.
        if (!path.equals(PREFIX + "/studio") && !path.startsWith(PREFIX + "/studio/")) {
            DolfinhosUser user = users.resolve(request);
            if (user != null) forward.header("x-dolfinhos-identity", sign(user));
        }

        AsyncContext async = request.startAsync(request, response);
        async.setTimeout(0); // a conversa e os avisos ao vivo ficam abertos
        client.sendAsync(forward.build(), info -> {
            response.setStatus(info.statusCode());
            info.headers().map().forEach((name, values) -> {
                if (!HOP_BY_HOP.contains(name.toLowerCase(Locale.ROOT)) && !name.startsWith(":")) values.forEach(value -> response.addHeader(name, value));
            });
            return new Relay(response);
        }).whenComplete((done, error) -> {
            if (error != null) {
                log.debug("A resposta do motor parou no meio", error);
                if (!response.isCommitted()) {
                    try {
                        fail(response, 503, "O assistente está reiniciando. Tente de novo em instantes.");
                    } catch (IOException e) {
                        log.debug("A pessoa fechou a página", e);
                    }
                }
            }
            async.complete();
        });
    }

    private static void fail(HttpServletResponse response, int status, String message) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json;charset=UTF-8");
        response.getOutputStream().write(("{\"message\":" + quote(message) + "}").getBytes(StandardCharsets.UTF_8));
    }

    /** JWT de um minuto que só o motor deste processo aceita. */
    private static String sign(DolfinhosUser user) {
        String claims = "{\"sub\":" + quote(user.id())
                + ",\"tenant_id\":" + (user.tenantId() == null ? "null" : quote(user.tenantId()))
                + ",\"roles\":" + quoteAll(user.roles())
                + ",\"exp\":" + (Instant.now().getEpochSecond() + 60) + "}";
        Base64.Encoder base64 = Base64.getUrlEncoder().withoutPadding();
        String body = base64.encodeToString("{\"alg\":\"HS256\",\"typ\":\"JWT\"}".getBytes(StandardCharsets.UTF_8)) + "." + base64.encodeToString(claims.getBytes(StandardCharsets.UTF_8));
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(Dolfinhos.IDENTITY_SECRET.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return body + "." + base64.encodeToString(mac.doFinal(body.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    private static String quoteAll(Collection<String> values) {
        return values.stream().map(DolfinhosHandler::quote).collect(Collectors.joining(",", "[", "]"));
    }

    /** Texto em JSON. À mão porque o Boot 3 e o 4 trazem versões do Jackson em pacotes diferentes. */
    static String quote(String text) {
        StringBuilder out = new StringBuilder("\"");
        for (char c : text.toCharArray()) {
            if (c == '"' || c == '\\') out.append('\\').append(c);
            else if (c < 0x20 || Character.isSurrogate(c)) out.append(String.format("\\u%04x", (int) c));
            else out.append(c);
        }
        return out.append('"').toString();
    }

    /** Escreve cada pedaço na resposta assim que chega. */
    private static final class Relay implements HttpResponse.BodySubscriber<Void> {
        private final HttpServletResponse response;
        private final CompletableFuture<Void> done = new CompletableFuture<>();
        private Flow.Subscription subscription;

        Relay(HttpServletResponse response) {
            this.response = response;
        }

        @Override
        public CompletionStage<Void> getBody() {
            return done;
        }

        @Override
        public void onSubscribe(Flow.Subscription subscription) {
            this.subscription = subscription;
            subscription.request(1);
        }

        @Override
        public void onNext(List<ByteBuffer> chunks) {
            try {
                for (ByteBuffer chunk : chunks) {
                    byte[] bytes = new byte[chunk.remaining()];
                    chunk.get(bytes);
                    response.getOutputStream().write(bytes);
                }
                response.flushBuffer();
                subscription.request(1);
            } catch (IOException | RuntimeException e) {
                subscription.cancel(); // a pessoa fechou a página
                done.completeExceptionally(e);
            }
        }

        @Override
        public void onError(Throwable error) {
            done.completeExceptionally(error);
        }

        @Override
        public void onComplete() {
            done.complete(null);
        }
    }
}
