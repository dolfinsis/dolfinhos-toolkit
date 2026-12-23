import { Body } from '@nestjs/common';
import { createOpenAI } from '@ai-sdk/openai';
import { createZodDto, ZodValidationPipe } from 'nestjs-zod';
import { z } from 'zod';

export { z };
export class Pedido extends createZodDto(z.object({ titulo: z.string(), valor: z.number() })) {}
export const Corpo = Body;
export const pipes = [new ZodValidationPipe()];
export const modeloDaApp = (baseURL: string) => createOpenAI({ apiKey: 'k', baseURL }).chat('gpt-x');
