import { Body, StandardSchemaValidationPipe } from '@nestjs/common';
import { createOpenAI } from '@ai-sdk/openai';
import { z } from 'zod';

export { z };
const schema = z.object({ titulo: z.string(), valor: z.number() });
export type Pedido = z.infer<typeof schema>;
export const Pedido = Object;
export const Corpo = () => Body({ schema });
export const pipes = [new StandardSchemaValidationPipe()];
export const modeloDaApp = (baseURL: string) => createOpenAI({ apiKey: 'k', baseURL }).chat('gpt-x');
