package com.dolfinsis.dolfinhos;

import jakarta.servlet.http.HttpServletRequest;

/** Diz ao Dolfinhos quem está pedindo, a partir do login que a aplicação já tem. Declare um bean. */
@FunctionalInterface
public interface DolfinhosUserResolver {
    /** A pessoa da requisição, ou {@code null} para responder 401. */
    DolfinhosUser resolve(HttpServletRequest request);
}
