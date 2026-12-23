package com.dolfinsis.dolfinhos;

import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.zip.GZIPInputStream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** Acha o Node que roda o motor: o configurado, o do PATH ou um baixado de nodejs.org e conferido pelo hash. */
final class NodeBinary {
    private static final Logger log = LoggerFactory.getLogger("dolfinhos");
    private static final String VERSION = "v24.24.0";
    private static final int OLDEST = 20;
    // De https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
    private static final Map<String, String> SHA256 = Map.of(
            "node-v24.24.0-darwin-arm64.tar.gz", "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
            "node-v24.24.0-darwin-x64.tar.gz", "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
            "node-v24.24.0-linux-arm64.tar.gz", "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8",
            "node-v24.24.0-linux-x64.tar.gz", "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
            "win-arm64/node.exe", "d195496fd982b3eb399836039a4e94a110c887aa500d33ac3e4c0a4f347de096",
            "win-x64/node.exe", "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e");

    private NodeBinary() {}

    static String find(String configured) {
        if (configured != null && !configured.isBlank()) {
            if (major(configured) < OLDEST) throw new DolfinhosException("dolfinhos.node-path não aponta para um Node " + OLDEST + " ou mais novo: " + configured);
            return configured;
        }
        if (major("node") >= OLDEST) return "node";
        try {
            return download(Path.of(System.getProperty("user.home"), ".cache", "dolfinhos")).toString();
        } catch (IOException e) {
            throw new DolfinhosException("Não achei o Node " + OLDEST + "+ no PATH nem consegui baixá-lo (" + e + "). Instale o Node ou aponte dolfinhos.node-path.", e);
        }
    }

    private static int major(String node) {
        try {
            Process process = new ProcessBuilder(node, "--version").redirectErrorStream(true).start();
            if (!process.waitFor(10, TimeUnit.SECONDS)) {
                process.destroyForcibly();
                return 0;
            }
            String version = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8).trim();
            return version.matches("v\\d+\\..*") ? Integer.parseInt(version.substring(1, version.indexOf('.'))) : 0;
        } catch (IOException e) {
            return 0;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return 0;
        }
    }

    static Path download(Path cache) throws IOException {
        String os = System.getProperty("os.name").toLowerCase(Locale.ROOT);
        String arch = System.getProperty("os.arch").matches("aarch64|arm64") ? "arm64" : "x64";
        boolean windows = os.contains("win") && !os.contains("darwin");
        // O Node de nodejs.org é feito para glibc; no Alpine ele nem abre.
        if (Files.exists(Path.of("/etc/alpine-release"))) throw new IOException("no Alpine, use `apk add nodejs`");
        String file = windows ? "win-" + arch + "/node.exe" : "node-" + VERSION + "-" + (os.contains("mac") ? "darwin" : "linux") + "-" + arch + ".tar.gz";

        Path target = cache.resolve("node-" + VERSION + "-" + arch + (windows ? ".exe" : ""));
        if (Files.isExecutable(target)) return target;
        log.info("Baixando o Node {} (só na primeira vez) para {}", VERSION, cache);
        Files.createDirectories(cache);
        Path archive = Files.createTempFile(cache, "node", ".download");
        Path binary = Files.createTempFile(cache, "node", ".tmp");
        try {
            HttpResponse<Path> response = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(15)).build()
                    .send(HttpRequest.newBuilder(URI.create("https://nodejs.org/dist/" + VERSION + "/" + file)).timeout(Duration.ofMinutes(5)).build(), HttpResponse.BodyHandlers.ofFile(archive));
            if (response.statusCode() != 200) throw new IOException("nodejs.org respondeu " + response.statusCode());
            if (!sha256(archive).equals(SHA256.get(file))) throw new IOException("o arquivo baixado não confere com o hash esperado");
            if (windows) Files.copy(archive, binary, StandardCopyOption.REPLACE_EXISTING);
            else extract(archive, "/bin/node", binary);
            if (!windows && !binary.toFile().setExecutable(true, true)) throw new IOException("não consegui tornar o Node executável");
            // De uma vez: outra instância subindo junto nunca vê o arquivo pela metade.
            return Files.move(binary, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("interrompido", e);
        } finally {
            Files.deleteIfExists(archive);
            Files.deleteIfExists(binary);
        }
    }

    /** Tira um arquivo de um .tar.gz (o Java não lê tar). O nome fica nos 100 primeiros bytes do cabeçalho; o tamanho, em octal, no 124. */
    private static void extract(Path archive, String suffix, Path target) throws IOException {
        try (DataInputStream in = new DataInputStream(new GZIPInputStream(Files.newInputStream(archive), 1 << 16))) {
            byte[] header = new byte[512];
            while (true) {
                in.readFully(header);
                if (header[0] == 0) throw new IOException("o Node não está no arquivo baixado");
                String name = new String(header, 0, 100, StandardCharsets.UTF_8).split("\0", 2)[0];
                long size = Long.parseLong(new String(header, 124, 11, StandardCharsets.US_ASCII).trim(), 8);
                if (name.endsWith(suffix) && header[156] == '0') {
                    try (var out = Files.newOutputStream(target)) {
                        byte[] buffer = new byte[1 << 16];
                        for (long left = size; left > 0; ) {
                            int n = in.read(buffer, 0, (int) Math.min(buffer.length, left));
                            if (n < 0) throw new IOException("arquivo incompleto");
                            out.write(buffer, 0, n);
                            left -= n;
                        }
                    }
                    return;
                }
                in.skipNBytes((size + 511) / 512 * 512);
            }
        }
    }

    private static String sha256(Path file) throws IOException {
        try (InputStream in = Files.newInputStream(file)) {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[1 << 16];
            for (int n; (n = in.read(buffer)) > 0; ) digest.update(buffer, 0, n);
            return HexFormat.of().formatHex(digest.digest());
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
