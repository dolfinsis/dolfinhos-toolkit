package com.dolfinsis.dolfinhos;

import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.Optional;

/** O que a segurança da aplicação precisa para reconhecer as chamadas do Dolfinhos. */
public final class Dolfinhos {
    // Só valem entre este processo e o motor dele, e mudam a cada subida.
    static final String IDENTITY_SECRET = random();
    static final String CALL_TOKEN = random();

    private Dolfinhos() {}

    /** Uma chamada da agenda ou de um operador, sem pessoa logada. {@code tenantId} é {@code null} se não há empresa. */
    public record ServiceCall(String tenantId) {}

    /** Reconhece as chamadas que o Dolfinhos faz sem uma pessoa (agenda, automações, operadores). */
    public static Optional<ServiceCall> serviceCall(HttpServletRequest request) {
        return same(request.getHeader("authorization"), "Bearer " + CALL_TOKEN)
                ? Optional.of(new ServiceCall(request.getHeader("x-tenant-id")))
                : Optional.empty();
    }

    /**
     * Se foi o Dolfinhos que fez a chamada, por uma pessoa ou não. Outro site não consegue imitar, então serve para
     * dispensar o CSRF: {@code csrf.ignoringRequestMatchers(Dolfinhos::isCall)}. Não diz quem é a pessoa.
     */
    public static boolean isCall(HttpServletRequest request) {
        return same(request.getHeader("x-dolfinhos-call"), CALL_TOKEN);
    }

    private static boolean same(String sent, String expected) {
        return sent != null && MessageDigest.isEqual(sent.getBytes(StandardCharsets.UTF_8), expected.getBytes(StandardCharsets.UTF_8));
    }

    private static String random() {
        byte[] bytes = new byte[48];
        new SecureRandom().nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }
}
