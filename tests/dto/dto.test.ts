import 'reflect-metadata';
import { Body, Controller, Get, Injectable, Module, Post, Query } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService, MetadataScanner } from '@nestjs/core';
import { ApiBody, ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsDateString, IsEmail, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString, Length, Min, ValidateNested } from 'class-validator';
import { toolJsonSchema } from '../../packages/core/src/index.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { z as z3 } from 'zod/v3';
import { discoverRoutes, inputSchemaOf, requestOf, type RouteInfo } from '../../packages/nestjs/src/index.js';

enum Fase {
  Novo = 'novo',
  Ganho = 'ganho',
}
enum Nivel {
  Baixo = 1,
  Alto = 2,
}
class Base {
  @IsInt() clienteId!: number;
}
class Item {
  @IsString() produto!: string;
  @IsInt() @Min(1) quantidade!: number;
}
class Pedido extends Base {
  @IsString() @Length(3, 80) titulo!: string;
  @IsOptional() @IsNumber() desconto?: number;
  @IsEnum(Fase) fase!: Fase;
  @IsEnum(Nivel) nivel!: Nivel;
  @IsIn(['pix', 'boleto']) pagamento!: string;
  @IsEmail() email!: string;
  @IsDateString() entrega!: string;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => Item) itens!: Item[];
  @ValidateNested() @Type(() => Item) brinde!: Item;
  @IsString({ each: true }) etiquetas!: string[];
}
class Produto {
  @ApiProperty({ description: 'Nome na vitrine', maxLength: 60 }) nome!: string;
  @ApiPropertyOptional({ enum: Fase }) fase?: Fase;
  @ApiProperty({ type: () => [Produto] }) relacionados!: Produto[];
}
class ComPlugin {
  valor!: number;
  static _OPENAPI_METADATA_FACTORY() {
    return { valor: { required: true, type: () => Number, minimum: 0 }, fase: { required: false, enum: Fase } };
  }
}
class Mudanca extends PartialType(OmitType(Pedido, ['itens'] as const)) {}
class Filtro {
  @IsOptional() @Type(() => Number) @IsInt() pagina?: number;
  @IsOptional() @IsString() busca?: string;
}
class DoNestjsZod {
  static schema = z.object({ cor: z.string() });
}
class DoZod3 {
  static schema = z3.object({ cor: z3.string(), peso: z3.number().optional() });
}
class SemNada {
  titulo!: string;
}
interface SoTipo {
  a: string;
}

@Controller('t')
class Rotas {
  @Post('pedido') pedido(@Body() _: Pedido) {}
  @Post('mudanca') mudanca(@Body() _: Mudanca) {}
  @Post('produto') produto(@Body() _: Produto) {}
  @Post('plugin') plugin(@Body() _: ComPlugin) {}
  @Post('zod4') zod4(@Body() _: DoNestjsZod) {}
  @Post('zod3') zod3(@Body() _: DoZod3) {}
  @Post('solto') solto(@Body('titulo') _: string, @Body('item') __: Item) {}
  @Post('lista') @ApiBody({ type: [Item] }) lista(@Body() _: Item[]) {}
  @Post('nada') nada(@Body() _: SemNada) {}
  @Post('tipo') tipo(@Body() _: SoTipo) {}
  @Get('filtro') filtro(@Query() _: Filtro) {}
  @Get('livre') livre(@Query() _: Record<string, string>) {}
  @Get('pagina') pagina(@Query('pagina') _: number, @Query('q') __: string) {}
}
@Injectable()
class Leitor {
  constructor(
    readonly discovery: DiscoveryService,
    readonly scanner: MetadataScanner,
  ) {}
}
@Module({ imports: [DiscoveryModule], controllers: [Rotas], providers: [{ provide: Leitor, useFactory: (d: DiscoveryService, s: MetadataScanner) => new Leitor(d, s), inject: [DiscoveryService, MetadataScanner] }] })
class App {}

let rotas: Record<string, RouteInfo>;
beforeAll(async () => {
  const app = await Test.createTestingModule({ imports: [App] }).compile();
  const { discovery, scanner } = app.get(Leitor);
  rotas = Object.fromEntries(discoverRoutes(discovery, scanner).map((r) => [r.handler, r]));
});
const vista = (nome: string) => toolJsonSchema(inputSchemaOf(rotas[nome]!)) as any;
const corpo = (nome: string) => vista(nome).properties.dados;

describe('DTOs da aplicação', () => {
  it('class-validator: tipos, enums, limites, herança, listas e DTOs aninhados', () => {
    const item = { type: 'object', properties: { produto: { type: 'string' }, quantidade: { type: 'integer', minimum: 1 } }, required: ['produto', 'quantidade'] };
    const dados = corpo('pedido');
    expect(dados.properties).toMatchObject({
      clienteId: { type: 'integer' },
      titulo: { type: 'string', minLength: 3, maxLength: 80 },
      desconto: { type: 'number' },
      fase: { enum: ['novo', 'ganho'] },
      pagamento: { enum: ['pix', 'boleto'] },
      email: { type: 'string', format: 'email' },
      entrega: { type: 'string', format: 'date-time' },
      itens: { type: 'array', minItems: 1, items: item },
      brinde: item,
      etiquetas: { type: 'array', items: { type: 'string' } },
    });
    expect(JSON.stringify(dados.properties.nivel)).toContain('2');
    expect(JSON.stringify(dados.properties.nivel)).not.toContain('Alto');
    expect([...dados.required].sort()).toEqual(['brinde', 'clienteId', 'email', 'entrega', 'etiquetas', 'fase', 'itens', 'nivel', 'pagamento', 'titulo']);
    expect(rotas.pedido!.unreadable).toBeUndefined();
  });

  it('PartialType e OmitType: tudo opcional, sem o campo tirado', () => {
    expect(corpo('mudanca').properties).toMatchObject({ titulo: { type: 'string' }, clienteId: { type: 'integer' } });
    expect(corpo('mudanca').properties).not.toHaveProperty('itens');
    expect(corpo('mudanca').required ?? []).toEqual([]);
  });

  it('@nestjs/swagger: decoradores, DTO recursivo e o que o plugin escreve', () => {
    expect(corpo('produto')).toMatchObject({
      properties: { nome: { type: 'string', description: 'Nome na vitrine', maxLength: 60 }, fase: { enum: ['novo', 'ganho'] }, relacionados: { type: 'array', items: { type: 'object' } } },
      required: ['nome', 'relacionados'],
    });
    expect(corpo('plugin')).toMatchObject({ properties: { valor: { type: 'number', minimum: 0 }, fase: { enum: ['novo', 'ganho'] } }, required: ['valor'] });
    expect(corpo('lista')).toMatchObject({ type: 'array', items: { properties: { produto: { type: 'string' } } } });
  });

  it('DTOs de schema Zod (nestjs-zod), inclusive do zod 3, e campos soltos', () => {
    expect(corpo('zod4')).toMatchObject({ properties: { cor: { type: 'string' } }, required: ['cor'] });
    expect(corpo('zod3')).toMatchObject({ properties: { cor: { type: 'string' }, peso: { type: 'number' } }, required: ['cor'] });
    expect(corpo('solto').properties).toMatchObject({ titulo: { type: 'string' }, item: { properties: { produto: { type: 'string' } } } });
  });

  it('query por DTO e por parâmetro chega à URL', () => {
    expect(vista('filtro').properties).toMatchObject({ pagina: { type: 'integer' }, busca: { type: 'string' } });
    expect(requestOf(rotas.filtro!, { pagina: 2, busca: 'a b' })).toBe('/t/filtro?pagina=2&busca=a+b');
    expect(vista('pagina').properties).toMatchObject({ pagina: { type: 'number' }, q: { type: 'string' } });
  });

  it('o que a IA vê é dica: a aplicação é quem recusa, e campo a mais não se perde', () => {
    const dados = { clienteId: 1, titulo: 'x', fase: 'novo', nivel: 2, pagamento: 'pix', email: 'nao-e-email', entrega: 'amanhã', itens: [], brinde: { produto: 'a', quantidade: 0 }, etiquetas: [], extra: 1 };
    expect(inputSchemaOf(rotas.pedido!).parse({ dados })).toEqual({ dados });
  });

  it('sem nada para ler, marca a rota e aceita qualquer corpo', () => {
    expect(rotas.nada!.unreadable).toEqual(['body']);
    expect(rotas.tipo!.unreadable).toEqual(['body']);
    expect(rotas.livre!.unreadable).toEqual(['query']);
    expect(inputSchemaOf(rotas.nada!).parse({ dados: { a: 1 } })).toEqual({ dados: { a: 1 } });
  });
});
