# @dolfinhos/studio

> Parte interna do toolkit: quem usa instala o pacote [`dolfinhos`](../dolfinhos/README.md), que já traz tudo.

Telas prontas de administração do Dolfinhos para React: aprovações de bots e automações, regras do que a IA faz sozinha, automações, base de conhecimento, memória, custos e auditoria. Fala com as rotas `/dolfinhos/*` do backend.

```bash
npm install dolfinhos
```

```tsx
import { DolfinhosStudio, StudioProvider } from 'dolfinhos/studio';
import 'dolfinhos/studio/styles.css';

<StudioProvider endpoint="/dolfinhos" headers={() => ({ authorization: `Bearer ${token()}` })} navigate={navigate}>
  <DolfinhosStudio />
</StudioProvider>
```

Cada tela também sai sozinha (`ApprovalsInbox`, `BehaviorSettings`, `KnowledgeBase`, `UsageReport`…). Para o visual da sua aplicação, redefina as variáveis em `.dlf`:

```css
.dlf {
  --dlf-font: var(--font-sans);
  --dlf-primary: #ffc83d;
  --dlf-radius: 0;
}
```

Documentação completa no [repositório do Dolfinhos Toolkit](https://github.com/dolfinsis/dolfinhos-toolkit). Licença MIT.
