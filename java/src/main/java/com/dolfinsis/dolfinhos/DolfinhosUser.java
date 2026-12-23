package com.dolfinsis.dolfinhos;

import java.util.Collection;
import java.util.List;
import java.util.Objects;

/**
 * Quem está pedindo.
 *
 * @param id identificador da pessoa na aplicação
 * @param tenantId empresa da pessoa. Separa os dados de cada uma: informe sempre que houver mais de uma
 * @param roles papéis, para saber quem administra (veja {@code dolfinhos.admin-roles})
 */
public record DolfinhosUser(String id, String tenantId, Collection<String> roles) {
    public DolfinhosUser {
        Objects.requireNonNull(id, "id");
        roles = List.copyOf(roles);
    }
}
