import { Body, ValidationPipe } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { IsNumber, IsString, Min } from 'class-validator';
import { z } from 'zod';

export { z };
export class Pedido {
  @ApiProperty() @IsString() titulo!: string;
  @IsNumber() @Min(1) valor!: number;
}
export const Corpo = Body;
export const pipes = [new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })];
export const modeloDaApp = (_: string) => null;
