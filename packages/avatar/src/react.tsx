import { useMemo } from 'react';
import { headSvg, type AvatarSpec, type Expression } from './index.js';

export interface OperatorHeadProps {
  avatar: AvatarSpec;
  expression?: Expression;
  /** Px. Padrão: 40. */
  size?: number;
  /** Nome do operador, para leitores de tela. Sem ele, o rosto é decorativo. */
  title?: string;
  className?: string;
  /** Padrão: sim. Desligue em miniaturas paradas (listas de escolha). */
  animated?: boolean;
  /** Fundo onde o rosto aparece; em `dark` a cor clareia. Padrão: `light`. */
  background?: 'light' | 'dark';
}

/** Rosto do operador. O SVG é gerado aqui a partir de dados validados (cor e formas de listas fixas). */
export function OperatorHead({ avatar, expression = 'idle', size = 40, title, className, animated = true, background = 'light' }: OperatorHeadProps) {
  const html = useMemo(
    () => headSvg(avatar, { expression, size, animated, background, ...(title ? { title } : {}) }),
    [avatar.shape, avatar.color, expression, size, title, animated, background],
  );
  return <span className={className} style={{ display: 'inline-flex', width: size, height: size }} dangerouslySetInnerHTML={{ __html: html }} />;
}

export type { AvatarSpec, Expression } from './index.js';
