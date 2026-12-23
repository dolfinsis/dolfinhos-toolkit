package com.dolfinsis.dolfinhos;

import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * Configuração em {@code dolfinhos.*}.
 *
 * @param provider {@code anthropic}, {@code openai} ou {@code deepseek}
 * @param apiKey chave do provedor
 * @param model modelo do assistente e dos operadores
 * @param secret 32 ou mais caracteres. Com ele, cada empresa pode cadastrar a própria chave de IA no Studio
 * @param databaseUrl Postgres ({@code postgresql://usuario:senha@host/banco}). Sem ele, tudo fica em memória
 * @param adminRoles papéis que administram a IA
 * @param description uma frase sobre a aplicação, para o assistente. Padrão: {@code spring.application.name}
 * @param includeTags só as rotas com estas etiquetas viram ações
 * @param readOnly só consultas
 * @param appUrl onde o Dolfinhos chama a aplicação. Padrão: {@code http://127.0.0.1:<porta>}
 * @param nodePath executável do Node 20 ou mais novo. Padrão: o do PATH ou, na falta, um baixado de nodejs.org
 */
@ConfigurationProperties("dolfinhos")
public record DolfinhosProperties(
        String provider,
        String apiKey,
        String model,
        String secret,
        String databaseUrl,
        @DefaultValue("ADMIN") List<String> adminRoles,
        String description,
        @DefaultValue List<String> includeTags,
        @DefaultValue("false") boolean readOnly,
        String appUrl,
        String nodePath) {}
