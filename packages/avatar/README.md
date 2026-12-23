# @dolfinhos/avatar

> Parte interna do toolkit: quem usa instala o pacote [`dolfinhos`](../dolfinhos/README.md), que já traz tudo.

O rosto dos operadores do Dolfinhos em SVG: uma forma arredondada em contorno grosso, com dois olhos ovais e sem boca. Toda expressão vem dos olhos. No alto à direita o contorno se abre e ali fica o sinal, um ponto que pulsa quando o operador está trabalhando ou esperando aprovação.

- **Formas:** `square`, `tab`, `circle`, `capsule`, `egg`, `pebble`, `hexagon`, `drop`.
- **Cores:** as 16 de `AVATAR_COLORS`. Todas têm contraste de pelo menos 3:1 em fundo branco, inclusive no ponto mais claro do degradê.
- **Expressões:**
  - `idle`: pisca de vez em quando;
  - `thinking`;
  - `speaking`;
  - `working`: usando uma ferramenta (o sinal pulsa);
  - `waiting`: esperando aprovação (o sinal pulsa);
  - `happy`;
  - `error`;
  - `sleeping`: operador pausado.

Uma cor por rosto, com degradê suave. Em fundo escuro, passe `background: 'dark'` e a cor clareia. Até 24 px entra um corte pequeno: contorno fechado, sem sinal. As animações param com `prefers-reduced-motion`.

```tsx
import { expressionFor, OperatorHead } from 'dolfinhos/react';

<OperatorHead avatar={operador.avatar} title={operador.name} expression={expressionFor(ultimoEvento?.type)} size={40} />
```

Fora do React, `headSvg(avatar, { expression, size, title, animated, background })` devolve o SVG como texto (para `innerHTML`, e-mail ou favicon). A cor inválida vira o azul padrão e o título é escapado, então dá para usar dados vindos do banco.
