package com.dolfinsis.dolfinhos;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** O processo do motor: sobe junto com a aplicação, reinicia se cair e sai com ela. */
final class Engine {
    private static final Logger log = LoggerFactory.getLogger("dolfinhos");
    private static final Pattern READY = Pattern.compile("DOLFINHOS_READY \\{\"port\":(\\d+)}");
    private static final int START_TIMEOUT = 60;
    private static final List<String> FILES = List.of("engine.mjs", "web/studio.js", "web/studio.css");
    // O motor não herda o resto: uma AI_API_KEY ou AUTH_* da aplicação mudaria a configuração dele sem querer.
    private static final List<String> INHERITED = List.of(
            "PATH", "Path", "HOME", "LANG", "TZ", "TMPDIR", "TEMP", "TMP", "SYSTEMROOT", "SystemRoot", "USERPROFILE",
            "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "NODE_USE_ENV_PROXY", "NODE_EXTRA_CA_CERTS", "NODE_OPTIONS",
            "OPENAI_BASE_URL", "ANTHROPIC_BASE_URL");

    private final CountDownLatch ready = new CountDownLatch(1);
    private final CountDownLatch stopping = new CountDownLatch(1);
    private final List<String> output = Collections.synchronizedList(new ArrayList<>());
    private String node;
    private Map<String, String> env;
    private byte[] spec;
    private Path dir;
    private volatile Process process;
    private volatile int port;

    int port() {
        return port;
    }

    /** Bloqueia até o motor atender. Lança com a mensagem dele se a configuração estiver errada. */
    void start(String node, Map<String, String> config, byte[] spec) {
        this.node = node;
        this.spec = spec;
        this.env = new HashMap<>(config);
        INHERITED.forEach(name -> {
            if (System.getenv(name) != null) env.putIfAbsent(name, System.getenv(name));
        });
        try {
            dir = unpack();
            spawn();
        } catch (IOException e) {
            stop();
            throw new DolfinhosException("Não consegui iniciar o motor do Dolfinhos: " + e, e);
        }
        Thread watcher = new Thread(this::watch, "dolfinhos");
        watcher.setDaemon(true);
        watcher.start();
        boolean started = false;
        try {
            started = ready.await(START_TIMEOUT, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        if (port == 0) {
            stop();
            throw new DolfinhosException("O Dolfinhos não subiu" + (started ? ":\n" + String.join("\n", output) : " em " + START_TIMEOUT + " s."));
        }
    }

    void stop() {
        stopping.countDown();
        Process running = process;
        if (running != null && running.isAlive()) {
            try {
                running.getOutputStream().close(); // o motor termina o que está fazendo e sai
            } catch (IOException ignored) {
                // já fechou
            }
            try {
                if (!running.waitFor(8, TimeUnit.SECONDS)) running.destroyForcibly();
            } catch (InterruptedException e) {
                running.destroyForcibly();
                Thread.currentThread().interrupt();
            }
        }
        if (dir == null) return;
        try {
            for (String file : FILES) Files.deleteIfExists(dir.resolve(file));
            Files.deleteIfExists(dir.resolve("web"));
            Files.deleteIfExists(dir);
        } catch (IOException e) {
            log.debug("Sobrou {} para o sistema limpar", dir, e);
        }
    }

    /** O Node não lê de dentro do jar. */
    private static Path unpack() throws IOException {
        Path dir = Files.createTempDirectory("dolfinhos");
        Files.createDirectory(dir.resolve("web"));
        for (String file : FILES) {
            try (InputStream in = Engine.class.getResourceAsStream("/dolfinhos/engine/" + file)) {
                if (in == null) throw new IOException("o motor não está no jar (no repositório, rode pnpm build:engine)");
                Files.copy(in, dir.resolve(file));
            }
        }
        return dir;
    }

    private void spawn() throws IOException {
        ProcessBuilder builder = new ProcessBuilder(node, dir.resolve("engine.mjs").toString()).redirectErrorStream(true);
        builder.environment().clear();
        builder.environment().putAll(env);
        process = builder.start();
        try {
            process.getOutputStream().write(spec);
            process.getOutputStream().write('\n');
            process.getOutputStream().flush();
        } catch (IOException ignored) {
            // morreu ao subir: a saída dele diz por quê
        }
    }

    private void watch() {
        int delay = 1;
        while (true) {
            try (BufferedReader lines = new BufferedReader(process.inputReader(StandardCharsets.UTF_8))) {
                for (String line; (line = lines.readLine()) != null; ) {
                    Matcher match = READY.matcher(line);
                    if (match.matches()) {
                        port = Integer.parseInt(match.group(1));
                        ready.countDown();
                        delay = 1;
                    } else if (!line.isBlank()) {
                        if (ready.getCount() > 0) output.add(line);
                        log.info(line);
                    }
                }
            } catch (IOException | UncheckedIOException e) {
                log.debug("A saída do motor fechou", e);
            }
            if (stopping.getCount() == 0) return;
            if (ready.getCount() > 0) {
                ready.countDown(); // não subiu: solta o start(), que vê a porta vazia
                return;
            }
            log.error("O motor do Dolfinhos caiu. Subindo de novo em {} s.", delay);
            try {
                if (stopping.await(delay, TimeUnit.SECONDS)) return;
                delay = Math.min(delay * 2, 30);
                spawn();
            } catch (IOException e) {
                log.error("Não consegui subir o motor do Dolfinhos.", e);
                return;
            } catch (InterruptedException e) {
                return;
            }
            if (stopping.getCount() == 0) process.destroyForcibly(); // a aplicação parou no meio da subida
        }
    }
}
