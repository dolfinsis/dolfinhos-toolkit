# @dolfinhos/react

> Parte interna do toolkit: quem usa instala o pacote [`dolfinhos`](../dolfinhos/README.md), que já traz tudo.

`DolfinhosAssistant` põe o assistente nas telas da aplicação, com o dolfinho. Para montar a interface do zero, há o provider e o hook, sem visual próprio. Recebe os eventos em SSE, mostra o que cada agente faz, pede aprovação das ações e restaura a conversa ao recarregar. O AI SDK não entra no navegador.

```bash
npm install dolfinhos
```

```tsx
<DolfinhosProvider endpoint="/dolfinhos" headers={() => ({ authorization: `Bearer ${token()}` })} context={{ cardId }}>
  <MeuPainel />
</DolfinhosProvider>

const { messages, pendingApproval, sendMessage, approveAction, rejectAction } = useDolfinhos();
```

Documentação completa no [repositório do Dolfinhos Toolkit](https://github.com/dolfinsis/dolfinhos-toolkit). Licença MIT.
