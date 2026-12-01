# @dolfinhos/react

Provider e hook para o painel do assistente em React, sem visual próprio: você monta a interface. Recebe os eventos em SSE, mostra o que cada agente faz, pede aprovação das ações e restaura a conversa ao recarregar. Não depende do core nem do AI SDK no navegador.

```bash
npm install @dolfinhos/react
```

```tsx
<DolfinhosProvider endpoint="/dolfinhos" headers={() => ({ authorization: `Bearer ${token()}` })} context={{ cardId }}>
  <MeuPainel />
</DolfinhosProvider>

const { messages, pendingApproval, sendMessage, approveAction, rejectAction } = useDolfinhos();
```

Documentação completa no [repositório do Dolfinhos Toolkit](https://github.com/dolfinsis/dolfinhos-toolkit). Licença MIT.
