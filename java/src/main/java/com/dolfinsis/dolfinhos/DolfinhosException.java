package com.dolfinsis.dolfinhos;

/** O Dolfinhos não conseguiu subir. A mensagem diz o que corrigir. */
public class DolfinhosException extends RuntimeException {
    DolfinhosException(String message) {
        super(message);
    }

    DolfinhosException(String message, Throwable cause) {
        super(message, cause);
    }
}
