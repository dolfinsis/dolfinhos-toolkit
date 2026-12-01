import { SetMetadata } from '@nestjs/common';
import type { CapabilityMeta } from '@dolfinhos/core';

export const AI_CAPABILITY = 'dolfinhos:capability';
export const AI_IGNORE = 'dolfinhos:ignore';

export interface AiCapabilityOptions extends CapabilityMeta {
  /** Nome da tool (padrão: `<controller>_<metodo>` em snake_case). */
  name?: string;
  /** Nome curto para a interface ("Mover negócio"). */
  title?: string;
  /** O que a ação faz, para o modelo decidir quando usar. */
  description?: string;
}

/** Ajusta como uma rota aparece para a IA. Sem ele, a rota é descoberta com valores inferidos. */
export const AiCapability = (options: AiCapabilityOptions) => SetMetadata(AI_CAPABILITY, options);

/** A IA nunca vê esta rota (ou nenhuma rota do controller, se aplicado na classe). */
export const AiIgnore = () => SetMetadata(AI_IGNORE, true);
