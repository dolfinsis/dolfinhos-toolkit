package com.dolfinsis.dolfinhos;

import java.lang.reflect.Method;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.ApplicationContext;
import org.springframework.context.ApplicationListener;
import org.springframework.context.annotation.Bean;
import org.springframework.core.env.Environment;
import org.springframework.util.ClassUtils;
import org.springframework.util.ReflectionUtils;
import org.springframework.web.servlet.handler.SimpleUrlHandlerMapping;

/** Liga o Dolfinhos à aplicação: {@code /dolfinhos/**} e o Studio em {@code /dolfinhos/studio}. Desligue com {@code dolfinhos.enabled=false}. */
@AutoConfiguration
@ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
@ConditionalOnProperty(name = "dolfinhos.enabled", matchIfMissing = true)
@EnableConfigurationProperties(DolfinhosProperties.class)
public class DolfinhosAutoConfiguration {
    private static final Logger log = LoggerFactory.getLogger("dolfinhos");
    private static final String SPRINGDOC = "org.springdoc.webmvc.api.OpenApiWebMvcResource";

    @Bean(destroyMethod = "stop")
    Engine dolfinhosEngine() {
        return new Engine();
    }

    @Bean
    SimpleUrlHandlerMapping dolfinhosHandlerMapping(Engine engine, ObjectProvider<DolfinhosUserResolver> users) {
        DolfinhosUserResolver resolver = users.getIfAvailable();
        if (resolver == null) {
            throw new DolfinhosException("Declare um bean DolfinhosUserResolver, que diz ao Dolfinhos quem está pedindo. Exemplo: "
                    + "@Bean DolfinhosUserResolver quem() { return request -> ...; }");
        }
        // Antes dos controllers, para um "/**" da aplicação não esconder o Dolfinhos.
        return new SimpleUrlHandlerMapping(Map.of(DolfinhosHandler.PREFIX + "/**", new DolfinhosHandler(engine, resolver)), -1);
    }

    @Bean
    ApplicationListener<ApplicationReadyEvent> dolfinhosStarter(Engine engine, DolfinhosProperties properties, ApplicationContext context) {
        return event -> {
            if (event.getApplicationContext() != context) return;
            Environment environment = context.getEnvironment();
            String port = environment.getProperty("local.server.port");
            if (port == null) {
                log.info("Sem servidor web de verdade (teste com MockMvc?): o Dolfinhos não sobe.");
                return;
            }
            engine.start(NodeBinary.find(properties.nodePath()), config(properties, environment, port), spec(context));
        };
    }

    private static Map<String, String> config(DolfinhosProperties properties, Environment environment, String port) {
        boolean platform = properties.provider() != null && properties.apiKey() != null && properties.model() != null;
        if (!platform && properties.secret() == null) {
            throw new DolfinhosException("Informe dolfinhos.provider, dolfinhos.api-key e dolfinhos.model (ou dolfinhos.secret, para cada empresa cadastrar a própria chave no Studio).");
        }
        String url = properties.appUrl();
        if (url == null) {
            String scheme = environment.getProperty("server.ssl.enabled", Boolean.class, environment.containsProperty("server.ssl.key-store")) ? "https" : "http";
            url = scheme + "://127.0.0.1:" + port + path(environment, "server.servlet.context-path") + path(environment, "spring.mvc.servlet.path");
        }
        Map<String, String> env = new HashMap<>();
        env.put("DOLFINHOS_EMBEDDED_SECRET", Dolfinhos.IDENTITY_SECRET);
        env.put("APP_SERVICE_TOKEN", Dolfinhos.CALL_TOKEN);
        env.put("APP_BASE_URL", url);
        env.put("APP_INCLUDE_TAGS", String.join(",", properties.includeTags()));
        env.put("APP_READ_ONLY", String.valueOf(properties.readOnly()));
        env.put("ADMIN_ROLES", String.join(",", properties.adminRoles()));
        put(env, "APP_DESCRIPTION", properties.description() != null ? properties.description() : environment.getProperty("spring.application.name"));
        put(env, "AI_PROVIDER", properties.provider() == null ? null : properties.provider().toLowerCase(Locale.ROOT));
        put(env, "AI_API_KEY", properties.apiKey());
        put(env, "AI_MODEL", properties.model());
        put(env, "DOLFINHOS_SECRET", properties.secret());
        put(env, "DATABASE_URL", properties.databaseUrl() == null ? null : properties.databaseUrl().replaceFirst("^jdbc:", ""));
        return env;
    }

    private static void put(Map<String, String> env, String name, String value) {
        if (value != null && !value.isBlank()) env.put(name, value);
    }

    private static String path(Environment environment, String property) {
        String path = environment.getProperty(property, "");
        return path.equals("/") ? "" : path.replaceFirst("/$", "");
    }

    /**
     * O OpenAPI que o springdoc monta, sem passar pela rede: {@code /v3/api-docs} costuma ficar fechado. Os métodos são
     * protegidos, mas têm a mesma assinatura no springdoc 2 (Boot 3) e no 3 (Boot 4).
     */
    private static byte[] spec(ApplicationContext context) {
        Class<?> type = ClassUtils.isPresent(SPRINGDOC, context.getClassLoader()) ? ClassUtils.resolveClassName(SPRINGDOC, context.getClassLoader()) : null;
        Object resource = type == null ? null : context.getBeanProvider(type).getIfAvailable();
        if (resource == null) {
            throw new DolfinhosException("O Dolfinhos lê as rotas pelo springdoc, e ele não está ativo. Adicione org.springdoc:springdoc-openapi-starter-webmvc-api "
                    + "(2.x no Boot 3, 3.x no Boot 4) e deixe springdoc.api-docs.enabled ligado. Com grupos (GroupedOpenApi), o Dolfinhos ainda não funciona.");
        }
        Method build = ReflectionUtils.findMethod(type, "getOpenApi", String.class, Locale.class);
        Method write = build == null ? null : ReflectionUtils.findMethod(type, "writeJsonValue", build.getReturnType());
        if (write == null) throw new DolfinhosException("Esta versão do springdoc não é compatível com o Dolfinhos.");
        ReflectionUtils.makeAccessible(build);
        ReflectionUtils.makeAccessible(write);
        byte[] json = (byte[]) ReflectionUtils.invokeMethod(write, resource, ReflectionUtils.invokeMethod(build, resource, "", Locale.getDefault()));
        // Vai numa linha só; quebra de linha em JSON só existe entre os campos (dentro dos textos ela é escapada).
        for (int i = 0; i < json.length; i++) if (json[i] == '\n' || json[i] == '\r') json[i] = ' ';
        return json;
    }
}
