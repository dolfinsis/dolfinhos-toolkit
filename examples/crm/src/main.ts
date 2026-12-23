import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { dolfinhosConfig, modeloDoAmbiente } from './dolfinhos.config.js';

const porta = Number(process.env.PORT ?? 3000);
const app = await NestFactory.create(AppModule.com(dolfinhosConfig(modeloDoAmbiente())));
await app.listen(porta, '127.0.0.1');
console.log(`CRM em http://localhost:${porta}`);
